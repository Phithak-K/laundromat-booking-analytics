"""Machine inventory, live status, schedule, unload, and maintenance routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo import ASCENDING, ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError

from app.db import DatabaseManager, get_db_manager, get_mongo_db
from app.schemas import (
    AuditAction,
    AuditSeverity,
    MachineCreate,
    MachineOut,
    MachineScheduleSlotOut,
    MachineStatus,
    MachineType,
    MachineUnloadResponse,
    MachineUpdate,
    MaintenanceLogOut,
    MaintenanceRecordCreate,
    MaintenanceRecordResponse,
)
from app.services import audit_service, booking_service, maintenance_service, simulator_service
from app.services.ws_manager import WebSocketManager
from app.utils.owner_auth import require_owner_access
from app.utils.serializers import (
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

router = APIRouter(prefix="/api/machines", tags=["machines"])


@router.get("", response_model=list[MachineOut], summary="List washers and dryers")
async def list_machines(
    machine_type: MachineType | None = Query(default=None),
    machine_status: MachineStatus | None = Query(default=None, alias="status"),
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[MachineOut]:
    await booking_service.expire_stale_holds(db, db_manager.redis)

    query: dict[str, Any] = {}
    if machine_type is not None:
        query["machine_type"] = machine_type.value
    if machine_status is not None:
        query["status"] = machine_status.value

    docs = await db.machines.find(query).sort("code", ASCENDING).to_list(length=200)
    return [MachineOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]


@router.post(
    "",
    response_model=MachineOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_owner_access)],
    summary="Register a new washer or dryer (owner guard)",
)
async def create_machine(
    payload: MachineCreate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> MachineOut:
    """Create a machine document using Decimal128 for pricing & energy fields."""
    now = utc_now()
    doc: dict[str, Any] = {
        "code": payload.code,
        "label": payload.label.strip(),
        "machine_type": payload.machine_type.value,
        "capacity_kg": payload.capacity_kg,
        "status": MachineStatus.AVAILABLE.value,
        "supported_temps": [t.value for t in payload.supported_temps],
        "pricing": payload.pricing.model_dump(),
        "energy_profile": payload.energy_profile.model_dump(),
        "cycle_count": 0,
        "last_maintained_cycle_count": 0,
        "last_maintained_at": None,
        "maintenance_threshold_cycles": payload.maintenance_threshold_cycles,
        "current_booking_id": None,
        "updated_at": now,
    }
    try:
        res = await db.machines.insert_one(prepare_mongo_doc(doc))
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Machine code '{payload.code}' already exists.",
        ) from exc

    doc["_id"] = res.inserted_id
    return MachineOut.model_validate(serialize_mongo_doc(doc))


@router.get(
    "/maintenance-logs",
    response_model=list[MaintenanceLogOut],
    summary="List recent machine maintenance & drum-cleaning logs",
)
async def get_maintenance_logs(
    machine_id: str | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=200),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[MaintenanceLogOut]:
    try:
        return await maintenance_service.list_maintenance_logs(
            db,
            machine_id=machine_id,
            limit=limit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.post(
    "/{machine_id}/maintenance",
    response_model=MaintenanceRecordResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_owner_access)],
    summary="Log maintenance / drum cleaning and reset cycles-since-maintenance (owner guard)",
)
async def record_maintenance(
    machine_id: str,
    payload: MaintenanceRecordCreate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> MaintenanceRecordResponse:
    try:
        return await maintenance_service.record_machine_maintenance(db, machine_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.patch(
    "/{machine_id}",
    response_model=MachineOut,
    dependencies=[Depends(require_owner_access)],
    summary="Update machine configuration or status (owner guard)",
)
async def update_machine(
    machine_id: str,
    payload: MachineUpdate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> MachineOut:
    """Partially update a machine document."""
    try:
        machine_oid = str_to_object_id(machine_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc

    updates: dict[str, Any] = {}
    if payload.label is not None:
        updates["label"] = payload.label.strip()
    if payload.status is not None:
        updates["status"] = payload.status.value
    if payload.pricing is not None:
        updates["pricing"] = payload.pricing.model_dump()
    if payload.energy_profile is not None:
        updates["energy_profile"] = payload.energy_profile.model_dump()
    if payload.maintenance_threshold_cycles is not None:
        updates["maintenance_threshold_cycles"] = payload.maintenance_threshold_cycles

    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    existing_doc = await db.machines.find_one({"_id": machine_oid})
    if existing_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    if (
        payload.status is not None
        and existing_doc.get("status") == MachineStatus.RUNNING.value
        and payload.status != MachineStatus.RUNNING
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"เครื่อง {existing_doc.get('code')} กำลังทำงานอยู่ (RUNNING) "
                "กรุณารอจบรอบหรือหยุดรอบซักก่อนเปลี่ยนสถานะ"
            ),
        )

    updates["updated_at"] = utc_now()
    updated_doc = await db.machines.find_one_and_update(
        {"_id": machine_oid},
        {"$set": prepare_mongo_doc(updates)},
        return_document=ReturnDocument.AFTER,
    )
    if updated_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    diff: dict[str, Any] = {}
    if payload.status is not None and existing_doc.get("status") != payload.status.value:
        diff["status"] = f"{existing_doc.get('status')} -> {payload.status.value}"
    if payload.label is not None and existing_doc.get("label") != payload.label.strip():
        diff["label"] = f"{existing_doc.get('label')} -> {payload.label.strip()}"
    if (
        payload.maintenance_threshold_cycles is not None
        and existing_doc.get("maintenance_threshold_cycles") != payload.maintenance_threshold_cycles
    ):
        diff["maintenance_threshold_cycles"] = (
            f"{existing_doc.get('maintenance_threshold_cycles')} -> {payload.maintenance_threshold_cycles}"
        )
    if payload.pricing is not None:
        diff["pricing_updated"] = f"base={payload.pricing.base_price_thb:.2f}"

    if diff:
        await audit_service.record_audit_log(
            db,
            action=AuditAction.MACHINE_UPDATED,
            severity=AuditSeverity.MEDIUM,
            actor="OWNER",
            target_type="machine",
            target_id=str(updated_doc.get("code", machine_id)),
            summary=f"แก้ไขข้อมูลเครื่อง {updated_doc.get('code')} ({', '.join(diff.keys())})",
            changes=diff,
        )

    return MachineOut.model_validate(serialize_mongo_doc(updated_doc))


@router.get(
    "/{machine_id}/schedule",
    response_model=list[MachineScheduleSlotOut],
    summary="List upcoming active reserved/scheduled time slots on a machine",
)
async def get_machine_schedule(
    machine_id: str,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[MachineScheduleSlotOut]:
    try:
        return await booking_service.list_machine_schedule(db, db_manager.redis, machine_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.post(
    "/{machine_id}/unload",
    response_model=MachineUnloadResponse,
    summary="Open cabinet door to unload finished laundry (WASH_COMPLETED -> AVAILABLE)",
)
async def unload_machine(
    machine_id: str,
    request: Request,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> MachineUnloadResponse:
    ws_manager: WebSocketManager | None = getattr(request.app.state, "ws_manager", None)
    try:
        return await simulator_service.unload_machine_laundry(
            db,
            db_manager.redis,
            ws_manager,
            machine_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
