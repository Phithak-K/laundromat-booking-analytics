"""Virtual Holding Locker / Basket Rack service scaffold.

TODO(holding-workflow):
  - Implement atomic multi-document transaction for `WASH_COMPLETED -> MOVED_TO_HOLDING`:
      1) Transition booking to `MOVED_TO_HOLDING` and attach `holding_slot_code`
      2) Release the washing machine back to `AVAILABLE` (`current_booking_id = None`)
      3) Mark holding slot `OCCUPIED`, generate a one-time 4-digit pickup PIN, and store
         ONLY its salted hash (never plaintext) + `occupied_since` timestamp.
  - Implement `POST /api/holding-slots/{slot_code}/release` with PIN verification.
"""

from __future__ import annotations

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
)
from app.utils.serializers import (
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)


async def list_holding_slots(db: AsyncDatabase[dict[str, Any]]) -> list[HoldingSlotOut]:
    """Return all holding slots sorted by slot_code."""
    docs = await db.holding_slots.find({}).sort("slot_code", ASCENDING).to_list(length=100)
    return [HoldingSlotOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]


async def create_holding_slot(
    db: AsyncDatabase[dict[str, Any]],
    payload: HoldingSlotCreate,
) -> HoldingSlotOut:
    """Register a new physical basket / virtual holding slot."""
    now = utc_now()
    doc: dict[str, Any] = {
        "slot_code": payload.slot_code,
        "zone": payload.zone.strip(),
        "status": HoldingSlotStatus.EMPTY.value,
        "current_booking_id": None,
        "customer_alias": None,
        "pin_hint": None,
        "occupied_since": None,
        "updated_at": now,
    }
    try:
        res = await db.holding_slots.insert_one(prepare_mongo_doc(doc))
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Holding slot '{payload.slot_code}' already exists.",
        ) from exc

    doc["_id"] = res.inserted_id
    return HoldingSlotOut.model_validate(serialize_mongo_doc(doc))


async def assign_booking_to_holding_slot(
    db: AsyncDatabase[dict[str, Any]],
    payload: HoldingSlotAssignRequest,
) -> HoldingSlotOut:
    """Scaffold assignment of a booking to an empty holding slot.

    TODO(holding-workflow): Enforce `WASH_COMPLETED` state check, run inside a
    Replica Set transaction, generate & hash a 4-digit PIN, and release the machine.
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
    await db.holding_slots.update_one(
        {"_id": slot_doc["_id"]},
        {
            "$set": {
                "status": HoldingSlotStatus.OCCUPIED.value,
                "current_booking_id": booking_oid,
                "customer_alias": booking_doc.get("customer_alias"),
                "pin_hint": "PIN-TODO",
                "occupied_since": now,
                "updated_at": now,
            }
        },
    )

    updated_slot = await db.holding_slots.find_one({"_id": slot_doc["_id"]})
    if updated_slot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Holding slot missing after update.")
    return HoldingSlotOut.model_validate(serialize_mongo_doc(updated_slot))
