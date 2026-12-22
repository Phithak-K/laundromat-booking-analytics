"""Machine maintenance logging and cycle-baseline reset service.

Records immutable maintenance events into `maintenance_logs` and updates
`machines.last_maintained_cycle_count` / `last_maintained_at` atomically
within a MongoDB Replica Set multi-document transaction while preserving the
monotonic lifetime `cycle_count` for historical accuracy.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from pymongo import DESCENDING, ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase

from app.db import MAINTENANCE_LOGS_COLLECTION
from app.schemas import (
    AuditAction,
    AuditSeverity,
    MachineOut,
    MachineStatus,
    MaintenanceLogOut,
    MaintenanceRecordCreate,
    MaintenanceRecordResponse,
)
from app.services import audit_service
from app.utils.serializers import (
    prepare_mongo_doc,
    quantize_money,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)


async def record_machine_maintenance(
    db: AsyncDatabase[dict[str, Any]],
    machine_id: str,
    payload: MaintenanceRecordCreate,
) -> MaintenanceRecordResponse:
    """Log a completed maintenance service and optionally reset cycles-since-maintenance."""
    machine_oid = str_to_object_id(machine_id)
    now = utc_now()

    async with db.client.start_session() as session:
        async with await session.start_transaction():
            machine_doc = await db.machines.find_one({"_id": machine_oid}, session=session)
            if machine_doc is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Machine not found.",
                )

            current_status = str(machine_doc.get("status", MachineStatus.AVAILABLE.value))
            if current_status == MachineStatus.RUNNING.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"ตู้ {machine_doc['code']} กำลังทำงานอยู่ (RUNNING) "
                        "ไม่สามารถบันทึกการล้างถังหรือซ่อมบำรุงระหว่างรอบปั่นได้"
                    ),
                )

            lifetime_cycles = int(machine_doc.get("cycle_count", 0))
            prev_baseline = int(machine_doc.get("last_maintained_cycle_count", 0))
            cycles_since_prev = max(0, lifetime_cycles - prev_baseline)
            next_threshold = (
                payload.new_threshold_cycles
                if payload.new_threshold_cycles is not None
                else int(machine_doc.get("maintenance_threshold_cycles", 200))
            )

            log_doc: dict[str, Any] = {
                "machine_id": machine_oid,
                "machine_code": str(machine_doc["code"]),
                "machine_type": str(machine_doc["machine_type"]),
                "maintenance_type": payload.maintenance_type.value,
                "performed_by": payload.performed_by.strip(),
                "notes": payload.notes.strip(),
                "cost_thb": quantize_money(payload.cost_thb),
                "cycles_at_maintenance": lifetime_cycles,
                "cycles_since_previous": cycles_since_prev,
                "counter_reset": payload.reset_cycle_counter,
                "next_threshold_cycles": next_threshold,
                "performed_at": now,
            }
            insert_res = await db[MAINTENANCE_LOGS_COLLECTION].insert_one(
                prepare_mongo_doc(log_doc),
                session=session,
            )
            log_doc["_id"] = insert_res.inserted_id

            machine_updates: dict[str, Any] = {
                "last_maintained_at": now,
                "maintenance_threshold_cycles": next_threshold,
                "updated_at": now,
            }
            if payload.reset_cycle_counter:
                machine_updates["last_maintained_cycle_count"] = lifetime_cycles
            if payload.restore_available and current_status in {
                MachineStatus.MAINTENANCE.value,
                MachineStatus.OFFLINE.value,
            }:
                machine_updates["status"] = MachineStatus.AVAILABLE.value

            updated_machine = await db.machines.find_one_and_update(
                {"_id": machine_oid},
                {"$set": prepare_mongo_doc(machine_updates)},
                return_document=ReturnDocument.AFTER,
                session=session,
            )
            if updated_machine is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Machine not found during maintenance update.",
                )

            await audit_service.record_audit_log(
                db,
                action=AuditAction.MAINTENANCE_RECORDED,
                severity=AuditSeverity.INFO,
                actor=payload.performed_by.strip() or "OWNER",
                target_type="machine",
                target_id=str(machine_doc["code"]),
                summary=(
                    f"บันทึกซ่อมบำรุง {machine_doc['code']} ({payload.maintenance_type.value}) "
                    f"ที่รอบสะสม #{lifetime_cycles}"
                    + (" · รีเซ็ตตัวนับรอบดูแลรักษาแล้ว" if payload.reset_cycle_counter else "")
                ),
                changes={
                    "maintenance_type": payload.maintenance_type.value,
                    "cost_thb": f"{quantize_money(payload.cost_thb):.2f}",
                    "cycles_at_maintenance": lifetime_cycles,
                    "counter_reset": payload.reset_cycle_counter,
                    "status_after": str(updated_machine.get("status", current_status)),
                },
                session=session,
            )

    return MaintenanceRecordResponse(
        machine=MachineOut.model_validate(serialize_mongo_doc(updated_machine)),
        log=MaintenanceLogOut.model_validate(serialize_mongo_doc(log_doc)),
    )


async def list_maintenance_logs(
    db: AsyncDatabase[dict[str, Any]],
    *,
    machine_id: str | None = None,
    limit: int = 30,
) -> list[MaintenanceLogOut]:
    """Return recent machine maintenance logs ordered newest-first."""
    query: dict[str, Any] = {}
    if machine_id is not None:
        query["machine_id"] = str_to_object_id(machine_id)

    docs = (
        await db[MAINTENANCE_LOGS_COLLECTION]
        .find(query)
        .sort("performed_at", DESCENDING)
        .limit(limit)
        .to_list(length=limit)
    )
    return [MaintenanceLogOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]
