"""Graceful Turnover holding service (Polymorphic Document + MongoDB Multi-Document ACID Transactions).

Concept — Graceful Turnover (no overtime penalty fees):
  After `WASH_COMPLETED` and a configurable grace period (default 15 minutes), unclaimed
  laundry can be moved into a holding slot so the washer/dryer returns to `AVAILABLE`
  immediately for the next customer.

Polymorphic variants in `holding_slots`:
  - `BASKET` (default demo flow): staff/attendant moves finished laundry to a numbered basket.
    Omits `pin_hash` and `pin_expires_at` fields in MongoDB.
  - `LOCKER` (optional self-pickup mode): stores salted PBKDF2 `pin_hash` (never plaintext) and
    `pin_expires_at` in MongoDB for 4-digit PIN customer unlock.
"""

from __future__ import annotations

from datetime import datetime, timedelta
import logging
from typing import Any

from fastapi import HTTPException, status
from pymongo import ASCENDING, ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError
import redis.asyncio as aioredis

from app.schemas import (
    AuditAction,
    AuditSeverity,
    BookingStatus,
    HoldingSlotAssignRequest,
    HoldingSlotAssignResponse,
    HoldingSlotCreate,
    HoldingSlotOut,
    HoldingSlotReleaseRequest,
    HoldingSlotReleaseResponse,
    HoldingSlotStatus,
    HoldingSlotType,
    MachineStatus,
)
from app.services import audit_service, email_service
from app.utils.security import generate_locker_pin, hash_locker_pin, verify_locker_pin
from app.utils.serializers import (
    decimal128_to_decimal,
    ensure_utc,
    object_id_to_str,
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

LOCKER_PIN_TTL_HOURS = 24
LOCKER_PIN_MAX_ATTEMPTS = 5
LOCKER_PIN_LOCKOUT_SECONDS = 300

logger = logging.getLogger(__name__)


def locker_pin_rate_limit_key(slot_code: str) -> str:
    """Return Redis counter key tracking failed 4-digit LOCKER PIN attempts."""
    return f"ratelimit:locker_pin:{slot_code.strip().upper()}"


async def _check_locker_pin_rate_limit(
    redis_client: aioredis.Redis | None,
    slot_code: str,
) -> None:
    """Reject unlock attempts with HTTP 429 when a LOCKER exceeds failed PIN quota."""
    if redis_client is None:
        return
    key = locker_pin_rate_limit_key(slot_code)
    try:
        raw_count = await redis_client.get(key)
        if raw_count is not None and int(raw_count) >= LOCKER_PIN_MAX_ATTEMPTS:
            ttl = await redis_client.ttl(key)
            retry_after = int(ttl) if isinstance(ttl, int) and ttl > 0 else LOCKER_PIN_LOCKOUT_SECONDS
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=(
                    f"Too many failed PIN attempts for locker '{slot_code}'. "
                    f"Try again in {retry_after}s or contact the shop owner for manual override."
                ),
                headers={"Retry-After": str(retry_after)},
            )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("Redis PIN rate-limit check skipped for %s (%s)", slot_code, exc)


async def _record_failed_locker_pin_attempt(
    redis_client: aioredis.Redis | None,
    slot_code: str,
) -> int | None:
    """Increment failed PIN attempt counter in Redis with a fixed lockout window."""
    if redis_client is None:
        return None
    key = locker_pin_rate_limit_key(slot_code)
    try:
        count = int(await redis_client.incr(key))
        if count == 1:
            await redis_client.expire(key, LOCKER_PIN_LOCKOUT_SECONDS)
        return count
    except Exception as exc:  # noqa: BLE001
        logger.warning("Redis PIN rate-limit increment skipped for %s (%s)", slot_code, exc)
        return None


async def _clear_locker_pin_rate_limit(
    redis_client: aioredis.Redis | None,
    slot_code: str,
) -> None:
    """Reset failed PIN attempt counter after successful unlock, override, or re-assignment."""
    if redis_client is None:
        return
    try:
        await redis_client.delete(locker_pin_rate_limit_key(slot_code))
    except Exception as exc:  # noqa: BLE001
        logger.warning("Redis PIN rate-limit cleanup skipped for %s (%s)", slot_code, exc)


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
    *,
    redis_client: aioredis.Redis | None = None,
) -> HoldingSlotAssignResponse:
    """Atomically move a `WASH_COMPLETED` booking to a `BASKET` or `LOCKER` slot and release the machine.

    Executes across 3 collections (`bookings`, `machines`, `holding_slots`) inside a single
    MongoDB Replica Set multi-document ACID transaction.
    """
    booking_oid = str_to_object_id(payload.booking_id)
    now = utc_now()
    one_time_pin: str | None = None

    async with db.client.start_session() as session:
        async with await session.start_transaction():
            booking_doc = await db.bookings.find_one({"_id": booking_oid}, session=session)
            if booking_doc is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found.")
            if booking_doc.get("status") != BookingStatus.WASH_COMPLETED.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Booking {booking_doc.get('booking_code')} must be WASH_COMPLETED "
                        f"before moving to holding (current: {booking_doc.get('status')})."
                    ),
                )

            slot_doc = await db.holding_slots.find_one(
                {"slot_code": payload.slot_code},
                session=session,
            )
            if slot_doc is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Holding slot not found.")
            if slot_doc.get("status") != HoldingSlotStatus.EMPTY.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Holding slot '{payload.slot_code}' is not EMPTY.",
                )

            slot_type = HoldingSlotType(slot_doc.get("slot_type", HoldingSlotType.BASKET.value))
            slot_updates: dict[str, Any] = {
                "status": HoldingSlotStatus.OCCUPIED.value,
                "current_booking_id": booking_oid,
                "customer_alias": booking_doc.get("customer_alias"),
                "occupied_since": now,
                "updated_at": now,
            }
            if slot_type == HoldingSlotType.LOCKER:
                one_time_pin = generate_locker_pin()
                slot_updates["pin_hash"] = hash_locker_pin(one_time_pin)
                slot_updates["pin_expires_at"] = now + timedelta(hours=LOCKER_PIN_TTL_HOURS)

            # 1) Claim holding slot atomically inside transaction
            updated_slot = await db.holding_slots.find_one_and_update(
                {"_id": slot_doc["_id"], "status": HoldingSlotStatus.EMPTY.value},
                {"$set": prepare_mongo_doc(slot_updates)},
                return_document=ReturnDocument.AFTER,
                session=session,
            )
            if updated_slot is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Holding slot '{payload.slot_code}' was claimed concurrently.",
                )

            # 2) Transition booking WASH_COMPLETED -> MOVED_TO_HOLDING
            booking_res = await db.bookings.update_one(
                {"_id": booking_oid, "status": BookingStatus.WASH_COMPLETED.value},
                {
                    "$set": prepare_mongo_doc(
                        {
                            "status": BookingStatus.MOVED_TO_HOLDING.value,
                            "holding_slot_code": payload.slot_code,
                            "holding_moved_at": now,
                            "updated_at": now,
                        }
                    )
                },
                session=session,
            )
            if booking_res.modified_count == 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Booking state changed concurrently during holding transfer.",
                )

            # 3) Release washing machine immediately back to AVAILABLE (Graceful Turnover)
            machine_res = await db.machines.update_one(
                {"_id": booking_doc["machine_id"]},
                {
                    "$set": {
                        "status": MachineStatus.AVAILABLE.value,
                        "current_booking_id": None,
                        "updated_at": now,
                    }
                },
                session=session,
            )

    slot_out = to_holding_slot_out(updated_slot)
    if slot_out.slot_type == HoldingSlotType.LOCKER:
        await _clear_locker_pin_rate_limit(redis_client, slot_out.slot_code)

    if await email_service.should_notify_email(db, booking_doc.get("customer_email")):
        email_service.notify_moved_to_holding(
            to_email=booking_doc.get("customer_email"),
            customer_alias=str(booking_doc.get("customer_alias") or "ลูกค้า"),
            booking_code=str(booking_doc.get("booking_code") or ""),
            machine_code=str(booking_doc.get("machine_code") or ""),
            slot_code=slot_out.slot_code,
            slot_type=slot_out.slot_type.value,
            zone=slot_out.zone,
            one_time_pin=one_time_pin,
        )

    return HoldingSlotAssignResponse(
        slot=slot_out,
        booking_id=object_id_to_str(booking_oid),
        machine_released=machine_res.modified_count > 0 or machine_res.matched_count > 0,
        one_time_pin=one_time_pin,
    )


async def release_holding_slot(
    db: AsyncDatabase[dict[str, Any]],
    slot_code: str,
    payload: HoldingSlotReleaseRequest,
    *,
    redis_client: aioredis.Redis | None = None,
) -> HoldingSlotReleaseResponse:
    """Atomically release an `OCCUPIED` holding slot and mark its linked booking `COMPLETED`.

    - `BASKET`: completes directly on attendant/customer pickup confirmation.
    - `LOCKER`: requires valid, non-expired 4-digit PIN (verified in constant time against
      `pin_hash` and protected by a Redis brute-force counter), unless `manual_override=True`
      is passed for owner recovery.
    """
    now = utc_now()
    if not payload.manual_override:
        await _check_locker_pin_rate_limit(redis_client, slot_code)

    async with db.client.start_session() as session:
        async with await session.start_transaction():
            slot_doc = await db.holding_slots.find_one({"slot_code": slot_code}, session=session)
            if slot_doc is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Holding slot not found.")
            if slot_doc.get("status") != HoldingSlotStatus.OCCUPIED.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Holding slot '{slot_code}' is not OCCUPIED (current: {slot_doc.get('status')}).",
                )

            slot_type = HoldingSlotType(slot_doc.get("slot_type", HoldingSlotType.BASKET.value))
            if slot_type == HoldingSlotType.LOCKER and not payload.manual_override:
                if not payload.pin:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="A 4-digit PIN is required to unlock a LOCKER slot (or use owner manual_override).",
                    )
                pin_expires_at = slot_doc.get("pin_expires_at")
                if isinstance(pin_expires_at, datetime) and ensure_utc(pin_expires_at) < now:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Locker PIN has expired; please contact the shop owner for manual override.",
                    )
                if not verify_locker_pin(payload.pin, slot_doc.get("pin_hash")):
                    attempts = await _record_failed_locker_pin_attempt(redis_client, slot_code)
                    if attempts is not None:
                        remaining = max(0, LOCKER_PIN_MAX_ATTEMPTS - attempts)
                        if remaining == 0:
                            raise HTTPException(
                                status_code=status.HTTP_403_FORBIDDEN,
                                detail=(
                                    f"Invalid 4-digit locker PIN. Locker '{slot_code}' is temporarily "
                                    f"locked for {LOCKER_PIN_LOCKOUT_SECONDS // 60} minutes after "
                                    f"{LOCKER_PIN_MAX_ATTEMPTS} failed attempts."
                                ),
                            )
                        raise HTTPException(
                            status_code=status.HTTP_403_FORBIDDEN,
                            detail=f"Invalid 4-digit locker PIN ({remaining} attempt(s) remaining).",
                        )
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Invalid 4-digit locker PIN.",
                    )

            linked_booking_oid = slot_doc.get("current_booking_id")
            slot_reset: dict[str, Any] = {
                "status": HoldingSlotStatus.EMPTY.value,
                "current_booking_id": None,
                "customer_alias": None,
                "occupied_since": None,
                "updated_at": now,
            }
            if slot_type == HoldingSlotType.LOCKER:
                slot_reset["pin_hash"] = None
                slot_reset["pin_expires_at"] = None

            updated_slot = await db.holding_slots.find_one_and_update(
                {"_id": slot_doc["_id"], "status": HoldingSlotStatus.OCCUPIED.value},
                {"$set": prepare_mongo_doc(slot_reset)},
                return_document=ReturnDocument.AFTER,
                session=session,
            )
            if updated_slot is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Holding slot '{slot_code}' was released concurrently.",
                )

            completed_booking_id: str | None = None
            completed_booking_doc: dict[str, Any] | None = None
            if linked_booking_oid is not None:
                completed_booking_doc = await db.bookings.find_one(
                    {"_id": linked_booking_oid},
                    session=session,
                )
                await db.bookings.update_one(
                    {
                        "_id": linked_booking_oid,
                        "status": BookingStatus.MOVED_TO_HOLDING.value,
                    },
                    {
                        "$set": prepare_mongo_doc(
                            {
                                "status": BookingStatus.COMPLETED.value,
                                "picked_up_at": now,
                                "updated_at": now,
                            }
                        )
                    },
                    session=session,
                )
                completed_booking_id = object_id_to_str(linked_booking_oid)

            if payload.manual_override:
                booking_code_txt = (
                    str(completed_booking_doc.get("booking_code"))
                    if completed_booking_doc is not None
                    else "—"
                )
                alias_txt = str(slot_doc.get("customer_alias") or "ลูกค้า")
                await audit_service.record_audit_log(
                    db,
                    action=AuditAction.LOCKER_MANUAL_OVERRIDE,
                    severity=AuditSeverity.HIGH,
                    actor="OWNER",
                    target_type="holding_slot",
                    target_id=slot_code,
                    summary=(
                        f"ปลดล็อกช่อง {slot_code} ({slot_type.value}) ด้วย Manual Override แทน PIN "
                        f"— ตั๋ว {booking_code_txt} ({alias_txt})"
                    ),
                    changes={
                        "slot_type": slot_type.value,
                        "booking_code": booking_code_txt,
                        "customer_alias": alias_txt,
                        "manual_override": True,
                    },
                    session=session,
                )

    if slot_type == HoldingSlotType.LOCKER:
        await _clear_locker_pin_rate_limit(redis_client, slot_code)

    if completed_booking_doc is not None:
        if await email_service.should_notify_email(db, completed_booking_doc.get("customer_email")):
            total_raw = (completed_booking_doc.get("pricing_snapshot") or {}).get("total_thb")
            total_str = f"{decimal128_to_decimal(total_raw):.2f}" if total_raw is not None else "0.00"
            email_service.notify_pickup_completed(
                to_email=completed_booking_doc.get("customer_email"),
                customer_alias=str(completed_booking_doc.get("customer_alias") or "ลูกค้า"),
                booking_code=str(completed_booking_doc.get("booking_code") or ""),
                machine_code=str(completed_booking_doc.get("machine_code") or ""),
                total_thb=total_str,
            )

    return HoldingSlotReleaseResponse(
        slot=to_holding_slot_out(updated_slot),
        completed_booking_id=completed_booking_id,
        released_via_override=payload.manual_override,
    )
