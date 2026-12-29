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
from pymongo import ASCENDING, DESCENDING, ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase
import redis.asyncio as aioredis

from app.schemas import (
    ALLOWED_BOOKING_TRANSITIONS,
    BookingCreate,
    BookingMode,
    BookingOut,
    BookingStatus,
    BookingTransitionRequest,
    CycleSource,
    CycleTimingMode,
    ExpireHoldsResponse,
    HoldingSlotAssignRequest,
    MachineEnergyProfile,
    MachinePricing,
    MachineScheduleSlotOut,
    MachineStatus,
    MachineType,
    PaymentMethod,
    WaterTemperature,
    WeatherCondition,
)
from app.services import cycle_log_service, email_service, holding_service, settings_service
from app.services.pricing_service import (
    calculate_initial_pricing_snapshot,
    reconcile_actual_cost,
)
from app.services.settings_service import BANGKOK_TZ
from app.utils.serializers import (
    decimal128_to_decimal,
    ensure_utc,
    object_id_to_str,
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

logger = logging.getLogger(__name__)

# Turnover buffer between consecutive scheduled time windows on the same machine
SCHEDULE_TURNOVER_BUFFER_MINUTES = 5
SCHEDULE_LATE_ARRIVAL_GRACE_MINUTES = 10
OVERLAP_BLOCKING_STATUSES: list[str] = [
    BookingStatus.RESERVED.value,
    BookingStatus.CHECKED_IN.value,
    BookingStatus.RUNNING.value,
]


def hold_lock_key(machine_id: str) -> str:
    """Canonical Redis key for a machine's 5-minute reservation hold lock."""
    return f"hold:machine:{machine_id}"


def schedule_lock_key(machine_id: str) -> str:
    """Short-lived Redis mutex serializing overlapping schedule checks per machine."""
    return f"lock:schedule:{machine_id}"


def _format_bkk_window(start_dt: datetime, end_dt: datetime) -> str:
    s_bkk = ensure_utc(start_dt).astimezone(BANGKOK_TZ)
    e_bkk = ensure_utc(end_dt).astimezone(BANGKOK_TZ)
    if s_bkk.date() == e_bkk.date():
        return f"{s_bkk.strftime('%d/%m %H:%M')}–{e_bkk.strftime('%H:%M')} น."
    return f"{s_bkk.strftime('%d/%m %H:%M')}–{e_bkk.strftime('%d/%m %H:%M')} น."


async def _find_overlapping_booking(
    db: AsyncDatabase[dict[str, Any]],
    machine_oid: Any,
    wash_start_at: datetime,
    wash_end_at: datetime,
    *,
    session: Any = None,
) -> dict[str, Any] | None:
    """Detect any active booking whose `[wash_start_at, wash_end_at]` overlaps (with 5-min turnover buffer)."""
    buffered_start = ensure_utc(wash_start_at) - timedelta(minutes=SCHEDULE_TURNOVER_BUFFER_MINUTES)
    buffered_end = ensure_utc(wash_end_at) + timedelta(minutes=SCHEDULE_TURNOVER_BUFFER_MINUTES)
    return await db.bookings.find_one(
        {
            "machine_id": machine_oid,
            "status": {"$in": OVERLAP_BLOCKING_STATUSES},
            "wash_start_at": {"$lt": buffered_end},
            "wash_end_at": {"$gt": buffered_start},
        },
        session=session,
    )


async def list_machine_schedule(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    machine_id: str,
) -> list[MachineScheduleSlotOut]:
    """Return upcoming active time slots on a specific machine ordered chronologically."""
    await expire_stale_holds(db, redis_client)
    machine_oid = str_to_object_id(machine_id)
    now = utc_now()
    cursor = (
        db.bookings.find(
            {
                "machine_id": machine_oid,
                "status": {"$in": OVERLAP_BLOCKING_STATUSES},
                "wash_end_at": {"$gt": now},
            }
        )
        .sort("wash_start_at", ASCENDING)
        .limit(50)
    )
    docs = await cursor.to_list(length=50)
    slots: list[MachineScheduleSlotOut] = []
    for doc in docs:
        if doc.get("wash_start_at") is None or doc.get("wash_end_at") is None:
            continue
        ser = serialize_mongo_doc(doc)
        slots.append(
            MachineScheduleSlotOut(
                booking_id=ser["id"],
                booking_code=ser["booking_code"],
                machine_code=ser["machine_code"],
                booking_mode=BookingMode(ser.get("booking_mode", BookingMode.IMMEDIATE.value)),
                status=BookingStatus(ser["status"]),
                water_temp=WaterTemperature(ser["water_temp"]),
                wash_start_at=ser["wash_start_at"],
                wash_end_at=ser["wash_end_at"],
                pickup_scheduled_at=ser.get("pickup_scheduled_at"),
                auto_hold_after_wash=bool(ser.get("auto_hold_after_wash", False)),
            )
        )
    return slots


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

        if booking.get("booking_mode") != BookingMode.SCHEDULED.value:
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


async def _create_scheduled_booking(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    payload: BookingCreate,
    *,
    now: datetime,
    booking_code: str,
    customer_user_id: str | None,
    customer_email: str | None,
) -> BookingOut:
    """Create an advance time-slot booking with separate pickup time & strict overlap protection.

    Concurrency control:
      1. Short-lived Redis per-machine schedule mutex (`SET lock:schedule:{id} NX EX 10`)
      2. MongoDB Replica Set multi-document transaction checking `[wash_start_at, wash_end_at]`
         overlap (with 5-min turnover buffer) via `idx_bookings_machine_schedule`.
    """
    if payload.wash_start_at is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="กรุณาระบุเวลาเริ่มซักล่วงหน้า (wash_start_at) สำหรับการจองล่วงหน้า",
        )

    wash_start = ensure_utc(payload.wash_start_at)
    if wash_start < now + timedelta(minutes=1):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="เวลาเริ่มซักล่วงหน้าต้องอยู่ในอนาคต (อย่างน้อยอีก 1 นาทีจากปัจจุบัน)",
        )
    if wash_start > now + timedelta(days=7):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="สามารถจองล่วงหน้าได้สูงสุด 7 วัน",
        )

    machine_oid = str_to_object_id(payload.machine_id)
    mutex_acquired = False
    if redis_client is not None:
        try:
            acquired = await redis_client.set(
                schedule_lock_key(payload.machine_id),
                booking_code,
                nx=True,
                ex=10,
            )
            if not acquired:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="มีลูกค้าอีกท่านกำลังยืนยันคิวล่วงหน้าบนตู้นี้อยู่ กรุณาลองใหม่อีกครั้ง",
                )
            mutex_acquired = True
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning("Redis schedule mutex skipped (%s); relying on MongoDB transaction.", exc)

    try:
        store_settings = await settings_service.get_store_settings(db)
        grace_minutes = store_settings.holding_grace_period_minutes

        async with db.client.start_session() as session:
            async with await session.start_transaction():
                machine_doc = await db.machines.find_one({"_id": machine_oid}, session=session)
                if machine_doc is None:
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")
                if machine_doc.get("status") in {
                    MachineStatus.OFFLINE.value,
                    MachineStatus.MAINTENANCE.value,
                }:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"ตู้ {machine_doc['code']} ปิดปรับปรุงชั่วคราว ({machine_doc.get('status')})",
                    )

                supported_temps = machine_doc.get("supported_temps", [])
                if payload.water_temp.value not in supported_temps:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=(
                            f"Water temperature {payload.water_temp.value} is not supported by "
                            f"{machine_doc.get('code')}."
                        ),
                    )

                default_minutes = (
                    40 if machine_doc.get("machine_type") == MachineType.DRYER.value else 30
                )
                cycle_minutes = payload.duration_minutes or default_minutes
                wash_end = wash_start + timedelta(minutes=cycle_minutes)

                pickup_at = (
                    ensure_utc(payload.pickup_scheduled_at)
                    if payload.pickup_scheduled_at is not None
                    else wash_end
                )
                if pickup_at < wash_end:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail="เวลานัดรับผ้าต้องไม่เร็วกว่าเวลาซักเสร็จ",
                    )
                if pickup_at > wash_end + timedelta(hours=24):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail="สามารถกำหนดเวลานัดรับผ้าได้ไม่เกิน 24 ชั่วโมงหลังซักเสร็จ",
                    )

                overlap = await _find_overlapping_booking(
                    db,
                    machine_oid,
                    wash_start,
                    wash_end,
                    session=session,
                )
                if overlap is not None:
                    window_txt = _format_bkk_window(overlap["wash_start_at"], overlap["wash_end_at"])
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=(
                            f"ช่วงเวลาที่เลือกทับซ้อนกับคิวบนตู้ {machine_doc['code']} ({window_txt}) "
                            f"— กรุณาเว้นช่วงอย่างน้อย {SCHEDULE_TURNOVER_BUFFER_MINUTES} นาทีหรือเลือกตู้อื่น"
                        ),
                    )

                serialized_machine = serialize_mongo_doc(machine_doc)
                pricing = MachinePricing.model_validate(serialized_machine["pricing"])
                energy_profile = MachineEnergyProfile.model_validate(
                    serialized_machine["energy_profile"]
                )
                pricing_snapshot = calculate_initial_pricing_snapshot(
                    pricing,
                    energy_profile,
                    payload.water_temp,
                    store_settings=store_settings,
                    at_utc=wash_start,
                )

                auto_hold = (pickup_at - wash_end) > timedelta(minutes=grace_minutes)
                hold_expires_at = wash_start + timedelta(minutes=SCHEDULE_LATE_ARRIVAL_GRACE_MINUTES)

                booking_doc: dict[str, Any] = {
                    "booking_code": booking_code,
                    "machine_id": machine_oid,
                    "machine_code": machine_doc["code"],
                    "customer_alias": payload.customer_alias.strip(),
                    "customer_user_id": str_to_object_id(customer_user_id) if customer_user_id else None,
                    "customer_email": customer_email.strip().lower() if customer_email else None,
                    "booking_mode": BookingMode.SCHEDULED.value,
                    "water_temp": payload.water_temp.value,
                    "status": BookingStatus.RESERVED.value,
                    "pricing_snapshot": pricing_snapshot.model_dump(),
                    "actual_cost": None,
                    "holding_slot_code": None,
                    "wash_start_at": wash_start,
                    "wash_end_at": wash_end,
                    "pickup_scheduled_at": pickup_at,
                    "auto_hold_after_wash": auto_hold,
                    "hold_expires_at": hold_expires_at,
                    "started_at": None,
                    "wash_completed_at": None,
                    "holding_moved_at": None,
                    "picked_up_at": None,
                    "created_at": now,
                    "updated_at": now,
                }
                insert_res = await db.bookings.insert_one(
                    prepare_mongo_doc(booking_doc),
                    session=session,
                )
                booking_doc["_id"] = insert_res.inserted_id
    finally:
        if mutex_acquired and redis_client is not None:
            try:
                await redis_client.delete(schedule_lock_key(payload.machine_id))
            except Exception:  # noqa: BLE001
                pass

    booking_out = BookingOut.model_validate(serialize_mongo_doc(booking_doc))
    if await email_service.should_notify_email(db, booking_out.customer_email):
        email_service.notify_booking_reserved(
            to_email=booking_out.customer_email,
            customer_alias=booking_out.customer_alias,
            booking_code=booking_out.booking_code,
            machine_code=booking_out.machine_code,
            water_temp=booking_out.water_temp.value,
            total_thb=f"{booking_out.pricing_snapshot.total_thb:.2f}",
            hold_expires_at=booking_out.hold_expires_at,
            booking_mode=booking_out.booking_mode.value,
            wash_start_at=booking_out.wash_start_at,
            wash_end_at=booking_out.wash_end_at,
            pickup_scheduled_at=booking_out.pickup_scheduled_at,
            auto_hold_after_wash=booking_out.auto_hold_after_wash,
        )
    return booking_out


async def create_booking(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    payload: BookingCreate,
    *,
    hold_ttl_seconds: int = 300,
    customer_user_id: str | None = None,
    customer_email: str | None = None,
) -> BookingOut:
    """Create either an IMMEDIATE 5-min held booking or a SCHEDULED time-slot booking."""
    await expire_stale_holds(db, redis_client)

    now = utc_now()
    booking_code = f"BK-{now.strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"

    if payload.booking_mode == BookingMode.SCHEDULED:
        return await _create_scheduled_booking(
            db,
            redis_client,
            payload,
            now=now,
            booking_code=booking_code,
            customer_user_id=customer_user_id,
            customer_email=customer_email,
        )

    machine_oid = str_to_object_id(payload.machine_id)
    hold_expires_at = now + timedelta(seconds=hold_ttl_seconds)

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
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                f"Water temperature {payload.water_temp.value} is not supported by "
                f"{locked_machine.get('code')}."
            ),
        )

    try:
        default_minutes = (
            40 if locked_machine.get("machine_type") == MachineType.DRYER.value else 30
        )
        cycle_minutes = payload.duration_minutes or default_minutes
        wash_start = now
        wash_end = now + timedelta(minutes=cycle_minutes)

        # Ensure an immediate booking does not collide with an imminent scheduled reservation
        overlap = await _find_overlapping_booking(db, machine_oid, wash_start, wash_end)
        if overlap is not None:
            window_txt = _format_bkk_window(overlap["wash_start_at"], overlap["wash_end_at"])
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"ตู้ {locked_machine['code']} มีคิวจองล่วงหน้าใกล้ถึงเวลาแล้ว ({window_txt}) "
                    "กรุณาเลือกตู้อื่นหรือจองช่วงเวลาล่วงหน้าแทน"
                ),
            )

        store_settings = await settings_service.get_store_settings(db)
        pickup_at = (
            ensure_utc(payload.pickup_scheduled_at)
            if payload.pickup_scheduled_at is not None
            else wash_end
        )
        if pickup_at < wash_end:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="เวลานัดรับผ้าต้องไม่เร็วกว่าเวลาซักเสร็จ",
            )
        auto_hold = (pickup_at - wash_end) > timedelta(
            minutes=store_settings.holding_grace_period_minutes
        )

        serialized_machine = serialize_mongo_doc(locked_machine)
        pricing = MachinePricing.model_validate(serialized_machine["pricing"])
        energy_profile = MachineEnergyProfile.model_validate(serialized_machine["energy_profile"])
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
            "booking_mode": BookingMode.IMMEDIATE.value,
            "water_temp": payload.water_temp.value,
            "status": BookingStatus.RESERVED.value,
            "pricing_snapshot": pricing_snapshot.model_dump(),
            "actual_cost": None,
            "holding_slot_code": None,
            "wash_start_at": wash_start,
            "wash_end_at": wash_end,
            "pickup_scheduled_at": pickup_at,
            "auto_hold_after_wash": auto_hold,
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
    if await email_service.should_notify_email(db, booking_out.customer_email):
        email_service.notify_booking_reserved(
            to_email=booking_out.customer_email,
            customer_alias=booking_out.customer_alias,
            booking_code=booking_out.booking_code,
            machine_code=booking_out.machine_code,
            water_temp=booking_out.water_temp.value,
            total_thb=f"{booking_out.pricing_snapshot.total_thb:.2f}",
            hold_expires_at=booking_out.hold_expires_at,
            booking_mode=booking_out.booking_mode.value,
            wash_start_at=booking_out.wash_start_at,
            wash_end_at=booking_out.wash_end_at,
            pickup_scheduled_at=booking_out.pickup_scheduled_at,
            auto_hold_after_wash=booking_out.auto_hold_after_wash,
        )
    return booking_out


async def transition_booking_status(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    booking_id: str,
    payload: BookingTransitionRequest,
    *,
    actor_user_id: str | None = None,
    is_owner: bool = False,
    enforce_actor_check: bool = False,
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

    if enforce_actor_check and not is_owner:
        owner_uid_raw = booking_doc.get("customer_user_id")
        owner_uid = object_id_to_str(owner_uid_raw) if owner_uid_raw is not None else None
        if not actor_user_id or owner_uid != actor_user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You are not authorized to modify another customer's booking.",
            )
        if payload.target_status == BookingStatus.MOVED_TO_HOLDING:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the shop owner can move laundry into a holding slot.",
            )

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
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="holding_slot_code is required when transitioning to MOVED_TO_HOLDING.",
            )
        await holding_service.assign_booking_to_holding_slot(
            db,
            HoldingSlotAssignRequest(
                booking_id=booking_id,
                slot_code=payload.holding_slot_code,
            ),
            redis_client=redis_client,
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
        # Scheduled reservations claim the physical machine atomically upon check-in
        if booking_doc.get("booking_mode") == BookingMode.SCHEDULED.value:
            claimed = await db.machines.find_one_and_update(
                {"_id": booking_doc["machine_id"], "status": MachineStatus.AVAILABLE.value},
                {
                    "$set": {
                        "status": MachineStatus.RESERVED.value,
                        "current_booking_id": booking_oid,
                        "updated_at": now,
                    }
                },
                return_document=ReturnDocument.AFTER,
            )
            if claimed is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"ตู้ {booking_doc.get('machine_code')} ยังไม่ว่างในขณะนี้ "
                        "กรุณารอคิวก่อนหน้าจบหรือเปิดประตูเอาผ้าออกก่อน Check-in"
                    ),
                )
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

    # Clear ephemeral Redis hold lock once an IMMEDIATE customer checks in, cancels, or expires
    if (
        booking_doc.get("booking_mode") != BookingMode.SCHEDULED.value
        and payload.target_status
        in {
            BookingStatus.CHECKED_IN,
            BookingStatus.CANCELLED,
            BookingStatus.EXPIRED,
        }
    ):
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

    if await email_service.should_notify_email(db, booking_out.customer_email):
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
