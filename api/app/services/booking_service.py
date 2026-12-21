"""Booking service scaffold with strict state-transition contract.

TODO(concurrency):
  - Replace the two-step check-and-update in `create_booking` with an atomic
    `db.machines.find_one_and_update({"_id": machine_oid, "status": "AVAILABLE"}, ...)`
    paired with a Redis `SET hold:machine:{id} <booking_code> NX EX <ttl>` distributed lock.
  - Wrap booking creation + machine status mutation inside a MongoDB Replica Set
    multi-document transaction (`async with await client.start_session()`).
  - Add a background TTL expiration sweep for unclaimed `RESERVED` holds.
"""

from __future__ import annotations

from datetime import timedelta
import logging
import secrets
from typing import Any

from fastapi import HTTPException, status
from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase
import redis.asyncio as aioredis

from app.schemas import (
    ALLOWED_BOOKING_TRANSITIONS,
    BookingCreate,
    BookingOut,
    BookingStatus,
    BookingTransitionRequest,
    MachineEnergyProfile,
    MachinePricing,
    MachineStatus,
)
from app.services.pricing_service import calculate_initial_pricing_snapshot
from app.utils.serializers import (
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

logger = logging.getLogger(__name__)


async def list_bookings(
    db: AsyncDatabase[dict[str, Any]],
    *,
    status_filter: BookingStatus | None = None,
    limit: int = 50,
) -> list[BookingOut]:
    """Return recent bookings ordered by creation time descending."""
    query: dict[str, Any] = {}
    if status_filter is not None:
        query["status"] = status_filter.value

    cursor = db.bookings.find(query).sort("created_at", DESCENDING).limit(limit)
    docs = await cursor.to_list(length=limit)
    return [BookingOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]


async def create_booking(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    payload: BookingCreate,
    *,
    hold_ttl_seconds: int = 300,
) -> BookingOut:
    """Create a scaffold booking and reserve the selected machine.

    TODO(concurrency): Upgrade to atomic `find_one_and_update` + Redis `SET NX EX`
    lock + Replica Set transaction to guarantee zero double-booking under contention.
    """
    machine_oid = str_to_object_id(payload.machine_id)
    machine_doc = await db.machines.find_one({"_id": machine_oid})
    if machine_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    if machine_doc.get("status") != MachineStatus.AVAILABLE.value:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Machine {machine_doc.get('code')} is not AVAILABLE (current: {machine_doc.get('status')}).",
        )

    supported_temps = machine_doc.get("supported_temps", [])
    if payload.water_temp.value not in supported_temps:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Water temperature {payload.water_temp.value} is not supported by {machine_doc.get('code')}.",
        )

    serialized_machine = serialize_mongo_doc(machine_doc)
    pricing = MachinePricing.model_validate(serialized_machine["pricing"])
    energy_profile = MachineEnergyProfile.model_validate(serialized_machine["energy_profile"])
    pricing_snapshot = calculate_initial_pricing_snapshot(pricing, energy_profile, payload.water_temp)

    now = utc_now()
    hold_expires_at = now + timedelta(seconds=hold_ttl_seconds)
    booking_code = f"BK-{now.strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"

    booking_doc: dict[str, Any] = {
        "booking_code": booking_code,
        "machine_id": machine_oid,
        "machine_code": machine_doc["code"],
        "customer_alias": payload.customer_alias.strip(),
        "water_temp": payload.water_temp.value,
        "status": BookingStatus.RESERVED.value,
        "pricing_snapshot": pricing_snapshot.model_dump(),
        "holding_slot_code": None,
        "hold_expires_at": hold_expires_at,
        "created_at": now,
        "updated_at": now,
    }

    insert_res = await db.bookings.insert_one(prepare_mongo_doc(booking_doc))
    booking_doc["_id"] = insert_res.inserted_id

    await db.machines.update_one(
        {"_id": machine_oid},
        {
            "$set": {
                "status": MachineStatus.RESERVED.value,
                "current_booking_id": insert_res.inserted_id,
                "updated_at": now,
            }
        },
    )

    # Best-effort ephemeral Redis TTL hold key (scaffold placeholder)
    if redis_client is not None:
        try:
            await redis_client.set(
                f"hold:machine:{payload.machine_id}",
                booking_code,
                ex=hold_ttl_seconds,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("Could not write Redis hold key for machine %s: %s", payload.machine_id, exc)

    return BookingOut.model_validate(serialize_mongo_doc(booking_doc))


async def transition_booking_status(
    db: AsyncDatabase[dict[str, Any]],
    booking_id: str,
    payload: BookingTransitionRequest,
) -> BookingOut:
    """Validate and apply a booking finite-state transition.

    TODO(transactions):
      - Execute state transitions affecting multiple collections (machines, bookings,
        holding_slots) inside a MongoDB multi-document transaction.
      - Recalculate overtime fees on WASH_COMPLETED -> COMPLETED / MOVED_TO_HOLDING.
    """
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

    now = utc_now()
    updates: dict[str, Any] = {
        "status": payload.target_status.value,
        "updated_at": now,
    }
    if payload.holding_slot_code is not None:
        updates["holding_slot_code"] = payload.holding_slot_code

    await db.bookings.update_one({"_id": booking_oid}, {"$set": updates})

    # Sync basic machine status for the initial scaffold
    machine_status_map: dict[BookingStatus, MachineStatus] = {
        BookingStatus.RUNNING: MachineStatus.RUNNING,
        BookingStatus.WASH_COMPLETED: MachineStatus.WASH_COMPLETED,
        BookingStatus.MOVED_TO_HOLDING: MachineStatus.AVAILABLE,
        BookingStatus.COMPLETED: MachineStatus.AVAILABLE,
        BookingStatus.CANCELLED: MachineStatus.AVAILABLE,
        BookingStatus.EXPIRED: MachineStatus.AVAILABLE,
    }
    next_machine_status = machine_status_map.get(payload.target_status)
    if next_machine_status is not None:
        machine_update: dict[str, Any] = {
            "status": next_machine_status.value,
            "updated_at": now,
        }
        if next_machine_status == MachineStatus.AVAILABLE:
            machine_update["current_booking_id"] = None
        await db.machines.update_one({"_id": booking_doc["machine_id"]}, {"$set": machine_update})

    updated_doc = await db.bookings.find_one({"_id": booking_oid})
    if updated_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found after update.")
    return BookingOut.model_validate(serialize_mongo_doc(updated_doc))
