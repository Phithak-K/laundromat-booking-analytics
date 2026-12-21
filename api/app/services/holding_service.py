"""Virtual Holding Basket / Smart Locker service scaffold (Polymorphic Document pattern).

Supports two polymorphic variants in `holding_slots`:
  - `BASKET` (default demo flow): staff/attendant moves finished laundry to a numbered basket.
    Omits `pin_hash` and `pin_expires_at` fields in MongoDB.
  - `LOCKER` (optional self-pickup mode): stores `pin_hash` (salted hash, never plaintext) and
    `pin_expires_at` in MongoDB for 4-digit PIN customer unlock.

TODO(holding-workflow):
  - Implement atomic multi-document transaction for `WASH_COMPLETED -> MOVED_TO_HOLDING`:
      1) Transition booking to `MOVED_TO_HOLDING` and attach `holding_slot_code`
      2) Release the washing machine back to `AVAILABLE` (`current_booking_id = None`)
      3) Mark holding slot `OCCUPIED`; for `LOCKER` slots generate a CSPRNG 4-digit PIN,
         persist ONLY salted `pin_hash` + `pin_expires_at`, and return the one-time PIN once.
  - Implement `POST /api/holding-slots/{slot_code}/release` (attendant confirmation for `BASKET`,
    constant-time PIN verification for `LOCKER`).
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from fastapi import HTTPException, status
from pymongo import ASCENDING
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError

from app.schemas import (
    HoldingSlotAssignRequest,
    HoldingSlotCreate,
    HoldingSlotOut,
    HoldingSlotStatus,
    HoldingSlotType,
)
from app.utils.serializers import (
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

LOCKER_PIN_TTL_HOURS = 24


def build_holding_slot_doc(
    *,
    slot_code: str,
    zone: str,
    slot_type: HoldingSlotType = HoldingSlotType.BASKET,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Build a polymorphic MongoDB document for `BASKET` or `LOCKER`."""
    ts = now or utc_now()
    doc: dict[str, Any] = {
        "slot_code": slot_code,
        "slot_type": slot_type.value,
        "zone": zone.strip(),
        "status": HoldingSlotStatus.EMPTY.value,
        "current_booking_id": None,
        "customer_alias": None,
        "occupied_since": None,
        "updated_at": ts,
    }
    if slot_type == HoldingSlotType.LOCKER:
        doc["pin_hash"] = None
        doc["pin_expires_at"] = None
    return doc


def to_holding_slot_out(doc: dict[str, Any]) -> HoldingSlotOut:
    """Serialize a MongoDB `holding_slots` document without ever exposing `pin_hash`."""
    data = serialize_mongo_doc(doc)
    pin_hash = data.pop("pin_hash", None)
    data["has_pin"] = bool(pin_hash)
    data.setdefault("slot_type", HoldingSlotType.BASKET.value)
    return HoldingSlotOut.model_validate(data)


async def list_holding_slots(
    db: AsyncDatabase[dict[str, Any]],
    *,
    slot_type: HoldingSlotType | None = None,
) -> list[HoldingSlotOut]:
    """Return holding slots sorted by slot_code, optionally filtered by `slot_type`."""
    query: dict[str, Any] = {}
    if slot_type is not None:
        query["slot_type"] = slot_type.value

    docs = await db.holding_slots.find(query).sort("slot_code", ASCENDING).to_list(length=100)
    return [to_holding_slot_out(doc) for doc in docs]


async def create_holding_slot(
    db: AsyncDatabase[dict[str, Any]],
    payload: HoldingSlotCreate,
) -> HoldingSlotOut:
    """Register a new polymorphic holding slot (`BASKET` default or `LOCKER`)."""
    doc = build_holding_slot_doc(
        slot_code=payload.slot_code,
        zone=payload.zone,
        slot_type=payload.slot_type,
    )
    try:
        res = await db.holding_slots.insert_one(prepare_mongo_doc(doc))
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Holding slot '{payload.slot_code}' already exists.",
        ) from exc

    doc["_id"] = res.inserted_id
    return to_holding_slot_out(doc)


async def assign_booking_to_holding_slot(
    db: AsyncDatabase[dict[str, Any]],
    payload: HoldingSlotAssignRequest,
) -> HoldingSlotOut:
    """Scaffold assignment of a booking to an empty `BASKET` or `LOCKER` slot.

    TODO(holding-workflow): Enforce `WASH_COMPLETED` state check, run inside a
    Replica Set transaction, generate & hash a CSPRNG 4-digit PIN for `LOCKER`,
    and release the machine back to `AVAILABLE`.
    """
    booking_oid = str_to_object_id(payload.booking_id)
    booking_doc = await db.bookings.find_one({"_id": booking_oid})
    if booking_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found.")

    slot_doc = await db.holding_slots.find_one({"slot_code": payload.slot_code})
    if slot_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Holding slot not found.")
    if slot_doc.get("status") != HoldingSlotStatus.EMPTY.value:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Holding slot '{payload.slot_code}' is not EMPTY.",
        )

    now = utc_now()
    slot_type = HoldingSlotType(slot_doc.get("slot_type", HoldingSlotType.BASKET.value))
    updates: dict[str, Any] = {
        "status": HoldingSlotStatus.OCCUPIED.value,
        "current_booking_id": booking_oid,
        "customer_alias": booking_doc.get("customer_alias"),
        "occupied_since": now,
        "updated_at": now,
    }
    if slot_type == HoldingSlotType.LOCKER:
        # TODO(holding-workflow): Replace placeholder with salted hash of CSPRNG 4-digit PIN
        updates["pin_hash"] = "TODO-SALTED-PIN-HASH"
        updates["pin_expires_at"] = now + timedelta(hours=LOCKER_PIN_TTL_HOURS)

    await db.holding_slots.update_one(
        {"_id": slot_doc["_id"]},
        {"$set": prepare_mongo_doc(updates)},
    )

    updated_slot = await db.holding_slots.find_one({"_id": slot_doc["_id"]})
    if updated_slot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Holding slot missing after update.")
    return to_holding_slot_out(updated_slot)
