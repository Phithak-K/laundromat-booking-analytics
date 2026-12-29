"""System resilience primitives: startup crash recovery and background TTL hold sweeper.

Provides two operational safeguards:
  1. `recover_interrupted_running_machines`: on API startup, detects machines/bookings left
     stuck in `RUNNING` after an unexpected process/container restart (when in-memory
     simulator tasks are gone), recovers them gracefully, and records `SYSTEM_RECOVERY`
     entries in `audit_logs`.
  2. `BackgroundHoldSweeper`: lightweight asyncio loop that sweeps expired 5-minute
     `IMMEDIATE` holds and late `SCHEDULED` no-shows automatically so machines return to
     `AVAILABLE` and broadcast via MongoDB Change Streams without requiring manual refreshes.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from pymongo.asynchronous.database import AsyncDatabase
import redis.asyncio as aioredis

from app.schemas import (
    AuditAction,
    AuditSeverity,
    BookingStatus,
    BookingTransitionRequest,
    MachineStatus,
)
from app.services import audit_service, booking_service
from app.utils.serializers import object_id_to_str, utc_now

logger = logging.getLogger(__name__)


async def recover_interrupted_running_machines(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
) -> dict[str, list[str]]:
    """Recover machines and bookings left in `RUNNING` after an API restart.

    - Booked `RUNNING` machine: transitions the linked booking to `WASH_COMPLETED` so the
      customer is notified to collect laundry (preserving billing & cycle logs cleanly).
    - Unbooked / walk-in `RUNNING` machine: resets back to `AVAILABLE` and clears any stale
      Redis hold key.
    - Records a `SYSTEM_RECOVERY` (`MEDIUM`) audit trail entry for each recovered target.
    """
    now = utc_now()
    recovered_machines: list[str] = []
    recovered_bookings: list[str] = []

    running_machines = await db.machines.find({"status": MachineStatus.RUNNING.value}).to_list(length=200)
    for machine_doc in running_machines:
        machine_oid = machine_doc["_id"]
        machine_id_str = object_id_to_str(machine_oid)
        machine_code = str(machine_doc.get("code", machine_id_str))
        linked_booking_oid = machine_doc.get("current_booking_id")

        linked_booking: dict[str, Any] | None = None
        if linked_booking_oid is not None:
            linked_booking = await db.bookings.find_one(
                {"_id": linked_booking_oid, "status": BookingStatus.RUNNING.value}
            )

        if linked_booking is not None:
            booking_id_str = object_id_to_str(linked_booking["_id"])
            booking_code = str(linked_booking.get("booking_code", booking_id_str))
            await booking_service.transition_booking_status(
                db,
                redis_client,
                booking_id_str,
                BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED),
            )
            recovered_machines.append(machine_code)
            recovered_bookings.append(booking_code)
            await audit_service.record_audit_log(
                db,
                action=AuditAction.SYSTEM_RECOVERY,
                severity=AuditSeverity.MEDIUM,
                actor="SYSTEM",
                target_type="machine",
                target_id=machine_code,
                summary=(
                    f"กู้คืนตู้ {machine_code} ที่ค้าง RUNNING หลังเซิร์ฟเวอร์รีสตาร์ท "
                    f"→ เปลี่ยนตั๋ว {booking_code} เป็น WASH_COMPLETED อัตโนมัติ"
                ),
                changes={
                    "status": "RUNNING -> WASH_COMPLETED",
                    "booking_code": booking_code,
                    "reason": "startup_crash_recovery",
                },
            )
        else:
            res = await db.machines.update_one(
                {"_id": machine_oid, "status": MachineStatus.RUNNING.value},
                {
                    "$set": {
                        "status": MachineStatus.AVAILABLE.value,
                        "current_booking_id": None,
                        "updated_at": now,
                    }
                },
            )
            if res.modified_count > 0:
                if redis_client is not None:
                    try:
                        await redis_client.delete(booking_service.hold_lock_key(machine_id_str))
                    except Exception as exc:  # noqa: BLE001
                        logger.warning("Redis cleanup skipped during recovery for %s (%s)", machine_code, exc)
                recovered_machines.append(machine_code)
                await audit_service.record_audit_log(
                    db,
                    action=AuditAction.SYSTEM_RECOVERY,
                    severity=AuditSeverity.MEDIUM,
                    actor="SYSTEM",
                    target_type="machine",
                    target_id=machine_code,
                    summary=(
                        f"กู้คืนตู้ {machine_code} ที่ค้าง RUNNING (รอบ Walk-in/Simulator) "
                        "หลังเซิร์ฟเวอร์รีสตาร์ท → คืนสถานะ AVAILABLE อัตโนมัติ"
                    ),
                    changes={
                        "status": "RUNNING -> AVAILABLE",
                        "reason": "startup_crash_recovery",
                    },
                )

    # Also catch any orphaned RUNNING bookings whose machine was no longer RUNNING
    orphan_bookings = await db.bookings.find({"status": BookingStatus.RUNNING.value}).to_list(length=200)
    for booking_doc in orphan_bookings:
        booking_id_str = object_id_to_str(booking_doc["_id"])
        booking_code = str(booking_doc.get("booking_code", booking_id_str))
        machine_code = str(booking_doc.get("machine_code", "UNKNOWN"))
        await booking_service.transition_booking_status(
            db,
            redis_client,
            booking_id_str,
            BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED),
        )
        recovered_bookings.append(booking_code)
        await audit_service.record_audit_log(
            db,
            action=AuditAction.SYSTEM_RECOVERY,
            severity=AuditSeverity.MEDIUM,
            actor="SYSTEM",
            target_type="booking",
            target_id=booking_code,
            summary=(
                f"กู้คืนตั๋วจอง {booking_code} (ตู้ {machine_code}) ที่ค้าง RUNNING "
                "หลังเซิร์ฟเวอร์รีสตาร์ท → WASH_COMPLETED อัตโนมัติ"
            ),
            changes={
                "status": "RUNNING -> WASH_COMPLETED",
                "machine_code": machine_code,
                "reason": "startup_crash_recovery",
            },
        )

    if recovered_machines or recovered_bookings:
        logger.warning(
            "Startup crash recovery completed: machines=%s bookings=%s",
            recovered_machines,
            recovered_bookings,
        )
    return {
        "recovered_machines": recovered_machines,
        "recovered_bookings": recovered_bookings,
    }


class BackgroundHoldSweeper:
    """Periodic asyncio worker that expires stale booking holds and emits Change Stream updates."""

    def __init__(self, interval_seconds: int = 15) -> None:
        self.interval_seconds = interval_seconds
        self._task: asyncio.Task[None] | None = None

    @property
    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(
        self,
        db: AsyncDatabase[dict[str, Any]] | None,
        redis_client: aioredis.Redis | None,
    ) -> None:
        """Start the background sweep loop when MongoDB is available and interval > 0."""
        if db is None or self.interval_seconds <= 0:
            return
        await self.stop()
        self._task = asyncio.create_task(
            self._run_loop(db, redis_client),
            name="spinflow-hold-sweeper",
        )
        logger.info("Started background hold sweeper (interval=%ss).", self.interval_seconds)

    async def _run_loop(
        self,
        db: AsyncDatabase[dict[str, Any]],
        redis_client: aioredis.Redis | None,
    ) -> None:
        while True:
            try:
                res = await booking_service.expire_stale_holds(db, redis_client)
                if res.expired_count > 0:
                    logger.info(
                        "Background sweeper expired %d stale booking(s): %s",
                        res.expired_count,
                        res.expired_booking_ids,
                    )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.warning("Background hold sweep failed (%s); will retry next interval.", exc)

            await asyncio.sleep(self.interval_seconds)

    async def stop(self) -> None:
        """Cancel and await the background sweep task cleanly."""
        if self._task is None:
            return
        if not self._task.done():
            self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        self._task = None
