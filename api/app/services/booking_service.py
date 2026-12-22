"""Booking service implementing Phase 1 concurrency control and lifecycle transitions.

Key NoSQL mechanisms:
  - Redis `SET hold:machine:{machine_id} <booking_code> NX EX <ttl>` distributed hold lock
    preventing double-booking race conditions before touching MongoDB.
  - Atomic `db.machines.find_one_and_update({"_id": oid, "status": "AVAILABLE"}, ...)`
    as the authoritative database-level guard with clean rollback on failure.
  - Lazy + explicit TTL hold sweep (`expire_stale_holds`) releasing unclaimed 5-minute holds.
  - Atomic `$inc: {"cycle_count": 1}` on `machines` when a cycle reaches `WASH_COMPLETED`.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from decimal import Decimal
import logging
import secrets
from typing import Any

from fastapi import HTTPException, status
from pymongo import DESCENDING, ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase
import redis.asyncio as aioredis

from app.schemas import (
    ALLOWED_BOOKING_TRANSITIONS,
    BookingCreate,
    BookingOut,
    BookingStatus,
    BookingTransitionRequest,
    CycleSource,
    CycleTimingMode,
    ExpireHoldsResponse,
    HoldingSlotAssignRequest,
    MachineEnergyProfile,
    MachinePricing,
    MachineStatus,
    PaymentMethod,
    WaterTemperature,
    WeatherCondition,
)
from app.services import cycle_log_service, email_service, holding_service, settings_service
from app.services.pricing_service import (
    calculate_initial_pricing_snapshot,
    reconcile_actual_cost,
)
from app.utils.serializers import (
    decimal128_to_decimal,
    object_id_to_str,
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

logger = logging.getLogger(__name__)


def hold_lock_key(machine_id: str) -> str:
    """Canonical Redis key for a machine's 5-minute reservation hold lock."""
    return f"hold:machine:{machine_id}"


async def _release_redis_hold(redis_client: aioredis.Redis | None, machine_id: str) -> None:
    if redis_client is None:
        return
    try:
        await redis_client.delete(hold_lock_key(machine_id))
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed to delete Redis hold key for machine %s: %s", machine_id, exc)


async def expire_stale_holds(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None = None,
) -> ExpireHoldsResponse:
    """Transition expired `RESERVED` bookings to `EXPIRED` and release their machines."""
    now = utc_now()
    stale_cursor = db.bookings.find(
        {
            "status": BookingStatus.RESERVED.value,
            "hold_expires_at": {"$lte": now},
        }
    )
    stale_bookings = await stale_cursor.to_list(length=100)

    expired_count = 0
    released_machine_ids: list[str] = []

    for booking in stale_bookings:
        updated = await db.bookings.find_one_and_update(
            {
                "_id": booking["_id"],
                "status": BookingStatus.RESERVED.value,
            },
            {
                "$set": {
                    "status": BookingStatus.EXPIRED.value,
                    "updated_at": now,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        if updated is None:
            continue

        expired_count += 1
        machine_oid = booking["machine_id"]
        machine_id_str = object_id_to_str(machine_oid)

        machine_res = await db.machines.update_one(
            {
                "_id": machine_oid,
                "status": MachineStatus.RESERVED.value,
                "current_booking_id": booking["_id"],
            },
            {
                "$set": {
                    "status": MachineStatus.AVAILABLE.value,
                    "current_booking_id": None,
                    "updated_at": now,
                }
            },
        )
        if machine_res.modified_count > 0:
            released_machine_ids.append(machine_id_str)

        await _release_redis_hold(redis_client, machine_id_str)

    return ExpireHoldsResponse(
        expired_count=expired_count,
        released_machine_ids=released_machine_ids,
    )


async def list_bookings(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None = None,
    *,
    status_filter: BookingStatus | None = None,
    customer_user_id: str | None = None,
    limit: int = 50,
) -> list[BookingOut]:
    """Expire stale holds, then return recent bookings ordered by creation time descending."""
    await expire_stale_holds(db, redis_client)

    query: dict[str, Any] = {}
    if status_filter is not None:
        query["status"] = status_filter.value
    if customer_user_id is not None:
        query["customer_user_id"] = str_to_object_id(customer_user_id)

    cursor = db.bookings.find(query).sort("created_at", DESCENDING).limit(limit)
    docs = await cursor.to_list(length=limit)
    return [BookingOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]


async def create_booking(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    payload: BookingCreate,
    *,
    hold_ttl_seconds: int = 300,
    customer_user_id: str | None = None,
    customer_email: str | None = None,
) -> BookingOut:
    """Create a 5-minute held booking using Redis `SET NX EX` + atomic MongoDB `find_one_and_update`."""
    await expire_stale_holds(db, redis_client)

    machine_oid = str_to_object_id(payload.machine_id)
    now = utc_now()
    hold_expires_at = now + timedelta(seconds=hold_ttl_seconds)
    booking_code = f"BK-{now.strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"

    # Layer 1: Ephemeral Redis distributed hold lock (SET NX EX)
    redis_lock_acquired = False
    if redis_client is not None:
        try:
            acquired = await redis_client.set(
                hold_lock_key(payload.machine_id),
                booking_code,
                nx=True,
                ex=hold_ttl_seconds,
            )
            if not acquired:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Machine is currently held by another customer (active 5-minute TTL lock).",
                )
            redis_lock_acquired = True
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Redis unavailable during booking lock for machine %s (%s); falling back to MongoDB atomic guard.",
                payload.machine_id,
                exc,
            )

    # Layer 2: Authoritative atomic MongoDB `find_one_and_update`
    locked_machine = await db.machines.find_one_and_update(
        {"_id": machine_oid, "status": MachineStatus.AVAILABLE.value},
        {
            "$set": {
                "status": MachineStatus.RESERVED.value,
                "updated_at": now,
            }
        },
        return_document=ReturnDocument.AFTER,
    )

    if locked_machine is None:
        if redis_lock_acquired:
            await _release_redis_hold(redis_client, payload.machine_id)
        existing_machine = await db.machines.find_one({"_id": machine_oid})
        if existing_machine is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Machine {existing_machine.get('code')} is not AVAILABLE "
                f"(current: {existing_machine.get('status')})."
            ),
        )

    async def _rollback_reservation() -> None:
        await db.machines.update_one(
            {"_id": machine_oid, "status": MachineStatus.RESERVED.value},
            {
                "$set": {
                    "status": MachineStatus.AVAILABLE.value,
                    "current_booking_id": None,
                    "updated_at": utc_now(),
                }
            },
        )
        if redis_lock_acquired:
            await _release_redis_hold(redis_client, payload.machine_id)

    supported_temps = locked_machine.get("supported_temps", [])
    if payload.water_temp.value not in supported_temps:
        await _rollback_reservation()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"Water temperature {payload.water_temp.value} is not supported by "
                f"{locked_machine.get('code')}."
            ),
        )

    try:
        serialized_machine = serialize_mongo_doc(locked_machine)
        pricing = MachinePricing.model_validate(serialized_machine["pricing"])
        energy_profile = MachineEnergyProfile.model_validate(serialized_machine["energy_profile"])
        store_settings = await settings_service.get_store_settings(db)
        pricing_snapshot = calculate_initial_pricing_snapshot(
            pricing,
            energy_profile,
            payload.water_temp,
            store_settings=store_settings,
            at_utc=now,
        )

        booking_doc: dict[str, Any] = {
            "booking_code": booking_code,
            "machine_id": machine_oid,
            "machine_code": locked_machine["code"],
            "customer_alias": payload.customer_alias.strip(),
            "customer_user_id": str_to_object_id(customer_user_id) if customer_user_id else None,
            "customer_email": customer_email.strip().lower() if customer_email else None,
            "water_temp": payload.water_temp.value,
            "status": BookingStatus.RESERVED.value,
            "pricing_snapshot": pricing_snapshot.model_dump(),
            "actual_cost": None,
            "holding_slot_code": None,
            "hold_expires_at": hold_expires_at,
            "started_at": None,
            "wash_completed_at": None,
            "holding_moved_at": None,
            "picked_up_at": None,
            "created_at": now,
            "updated_at": now,
        }

        insert_res = await db.bookings.insert_one(prepare_mongo_doc(booking_doc))
        booking_doc["_id"] = insert_res.inserted_id

        await db.machines.update_one(
            {"_id": machine_oid},
            {"$set": {"current_booking_id": insert_res.inserted_id, "updated_at": now}},
        )
    except Exception:
        await _rollback_reservation()
        raise

    booking_out = BookingOut.model_validate(serialize_mongo_doc(booking_doc))
    email_service.notify_booking_reserved(
        to_email=booking_out.customer_email,
        customer_alias=booking_out.customer_alias,
        booking_code=booking_out.booking_code,
        machine_code=booking_out.machine_code,
        water_temp=booking_out.water_temp.value,
        total_thb=f"{booking_out.pricing_snapshot.total_thb:.2f}",
        hold_expires_at=booking_out.hold_expires_at,
    )
    return booking_out


async def transition_booking_status(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    booking_id: str,
    payload: BookingTransitionRequest,
    *,
    timing_mode: CycleTimingMode = CycleTimingMode.REALTIME,
    weather_condition: WeatherCondition = WeatherCondition.SUNNY,
    planned_duration_minutes: int = 30,
    estimated_finish_at: datetime | None = None,
    payment_method: PaymentMethod | None = None,
    amount_inserted_thb: Any | None = None,
    change_returned_thb: Any | None = None,
) -> BookingOut:
    """Validate and apply a booking finite-state transition with atomic counters & hold cleanup."""
    booking_oid = str_to_object_id(booking_id)
    booking_doc = await db.bookings.find_one({"_id": booking_oid})
    if booking_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found.")

    current_status = BookingStatus(booking_doc["status"])
    allowed_next = ALLOWED_BOOKING_TRANSITIONS.get(current_status, set())
    if payload.target_status not in allowed_next:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Invalid booking transition: {current_status.value} -> {payload.target_status.value}. "
                f"Allowed: {[s.value for s in sorted(allowed_next, key=lambda x: x.value)]}"
            ),
        )

    # Delegate WASH_COMPLETED -> MOVED_TO_HOLDING to the atomic multi-document holding transaction
    if payload.target_status == BookingStatus.MOVED_TO_HOLDING:
        if not payload.holding_slot_code:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="holding_slot_code is required when transitioning to MOVED_TO_HOLDING.",
            )
        await holding_service.assign_booking_to_holding_slot(
            db,
            HoldingSlotAssignRequest(
                booking_id=booking_id,
                slot_code=payload.holding_slot_code,
            ),
        )
        moved_doc = await db.bookings.find_one({"_id": booking_oid})
        if moved_doc is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found after move.")
        return BookingOut.model_validate(serialize_mongo_doc(moved_doc))

    now = utc_now()
    updates: dict[str, Any] = {
        "status": payload.target_status.value,
        "updated_at": now,
    }
    reconciled_actual_cost = None
    if payload.target_status == BookingStatus.CHECKED_IN:
        updates["hold_expires_at"] = None
    elif payload.target_status == BookingStatus.RUNNING:
        updates["started_at"] = now
        resolved_pm = payment_method or payload.payment_method
        resolved_inserted = (
            amount_inserted_thb if amount_inserted_thb is not None else payload.amount_inserted_thb
        )
        resolved_change = (
            change_returned_thb if change_returned_thb is not None else payload.change_returned_thb
        )
        if resolved_pm is not None:
            updates["payment_method"] = resolved_pm.value
        if resolved_inserted is not None:
            updates["amount_inserted_thb"] = resolved_inserted
        if resolved_change is not None:
            updates["change_returned_thb"] = resolved_change
    elif payload.target_status == BookingStatus.WASH_COMPLETED:
        updates["wash_completed_at"] = now
        machine_doc = await db.machines.find_one({"_id": booking_doc["machine_id"]})
        if machine_doc is not None:
            store_settings = await settings_service.get_store_settings(db)
            reconciled_actual_cost = await reconcile_actual_cost(
                db,
                booking_doc,
                machine_doc,
                store_settings,
                finished_at=now,
            )
            updates["actual_cost"] = reconciled_actual_cost.model_dump()
    elif payload.target_status == BookingStatus.COMPLETED:
        updates["picked_up_at"] = now

    await db.bookings.update_one({"_id": booking_oid}, {"$set": prepare_mongo_doc(updates)})

    machine_oid = booking_doc["machine_id"]
    machine_id_str = object_id_to_str(machine_oid)

    # Clear ephemeral Redis hold lock once customer checks in, cancels, or expires
    if payload.target_status in {
        BookingStatus.CHECKED_IN,
        BookingStatus.CANCELLED,
        BookingStatus.EXPIRED,
    }:
        await _release_redis_hold(redis_client, machine_id_str)

    # Synchronize machine status and atomically increment `cycle_count` on WASH_COMPLETED
    if payload.target_status == BookingStatus.RUNNING:
        await db.machines.update_one(
            {"_id": machine_oid},
            {"$set": {"status": MachineStatus.RUNNING.value, "updated_at": now}},
        )
    elif payload.target_status == BookingStatus.WASH_COMPLETED:
        updated_machine = await db.machines.find_one_and_update(
            {"_id": machine_oid},
            {
                "$set": {"status": MachineStatus.WASH_COMPLETED.value, "updated_at": now},
                "$inc": {"cycle_count": 1},
            },
            return_document=ReturnDocument.AFTER,
        )
        if updated_machine is not None and reconciled_actual_cost is not None:
            started_at_dt = booking_doc.get("started_at") or booking_doc.get("created_at") or now
            revenue_thb = decimal128_to_decimal(booking_doc["pricing_snapshot"]["total_thb"])
            pm_raw = (
                payment_method.value
                if payment_method is not None
                else payload.payment_method.value
                if payload.payment_method is not None
                else booking_doc.get("payment_method", PaymentMethod.COIN.value)
            )
            inserted_raw = (
                amount_inserted_thb
                if amount_inserted_thb is not None
                else payload.amount_inserted_thb
                if payload.amount_inserted_thb is not None
                else booking_doc.get("amount_inserted_thb")
            )
            change_raw = (
                change_returned_thb
                if change_returned_thb is not None
                else payload.change_returned_thb
                if payload.change_returned_thb is not None
                else booking_doc.get("change_returned_thb")
            )
            await cycle_log_service.record_machine_cycle_log(
                db,
                machine_doc=updated_machine,
                cycle_number=int(updated_machine.get("cycle_count", 1)),
                source=CycleSource.BOOKING,
                timing_mode=timing_mode,
                water_temp=WaterTemperature(booking_doc["water_temp"]),
                weather_condition=weather_condition,
                started_at=started_at_dt,
                completed_at=now,
                planned_duration_minutes=planned_duration_minutes,
                energy_kwh=reconciled_actual_cost.actual_kwh,
                electricity_cost_thb=reconciled_actual_cost.actual_electricity_cost_thb,
                water_cost_thb=reconciled_actual_cost.water_cost_thb,
                revenue_thb=revenue_thb,
                tariff_applied=reconciled_actual_cost.tariff_applied,
                payment_method=PaymentMethod(pm_raw),
                amount_inserted_thb=(
                    decimal128_to_decimal(inserted_raw) if inserted_raw is not None else revenue_thb
                ),
                change_returned_thb=(
                    decimal128_to_decimal(change_raw) if change_raw is not None else Decimal("0.00")
                ),
                booking_id=booking_oid,
            )
    elif payload.target_status in {
        BookingStatus.COMPLETED,
        BookingStatus.CANCELLED,
        BookingStatus.EXPIRED,
    }:
        await db.machines.update_one(
            {"_id": machine_oid, "current_booking_id": booking_oid},
            {
                "$set": {
                    "status": MachineStatus.AVAILABLE.value,
                    "current_booking_id": None,
                    "updated_at": now,
                }
            },
        )

    updated_doc = await db.bookings.find_one({"_id": booking_oid})
    if updated_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found after update.")
    booking_out = BookingOut.model_validate(serialize_mongo_doc(updated_doc))

    if payload.target_status == BookingStatus.RUNNING:
        email_service.notify_wash_started(
            to_email=booking_out.customer_email,
            customer_alias=booking_out.customer_alias,
            booking_code=booking_out.booking_code,
            machine_code=booking_out.machine_code,
            water_temp=booking_out.water_temp.value,
            estimated_finish_at=estimated_finish_at,
        )
    elif payload.target_status == BookingStatus.WASH_COMPLETED:
        email_service.notify_wash_completed(
            to_email=booking_out.customer_email,
            customer_alias=booking_out.customer_alias,
            booking_code=booking_out.booking_code,
            machine_code=booking_out.machine_code,
        )
    elif payload.target_status == BookingStatus.COMPLETED:
        email_service.notify_pickup_completed(
            to_email=booking_out.customer_email,
            customer_alias=booking_out.customer_alias,
            booking_code=booking_out.booking_code,
            machine_code=booking_out.machine_code,
            total_thb=f"{booking_out.pricing_snapshot.total_thb:.2f}",
        )

    return booking_out
