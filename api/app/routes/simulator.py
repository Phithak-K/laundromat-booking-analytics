"""Virtual IoT Machine Simulator routes (replaces physical ESP32/MQTT hardware in dev)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.asynchronous.database import AsyncDatabase

from app.db import DatabaseManager, get_db_manager, get_mongo_db
from app.schemas import (
    AutoCycleRequest,
    AutoCycleResponse,
    TelemetryEmitRequest,
    TelemetryRecordOut,
)
from app.services import simulator_service
from app.services.ws_manager import WebSocketManager

router = APIRouter(prefix="/api/simulator", tags=["simulator"])


def _get_ws_manager(request: Request) -> WebSocketManager:
    ws_manager: WebSocketManager | None = getattr(request.app.state, "ws_manager", None)
    if ws_manager is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="WebSocketManager is not initialized.",
        )
    return ws_manager


@router.get(
    "/telemetry",
    response_model=list[TelemetryRecordOut],
    summary="Read recent simulated IoT telemetry from MongoDB Time-Series collection",
)
async def get_recent_telemetry(
    machine_id: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[TelemetryRecordOut]:
    try:
        return await simulator_service.list_recent_telemetry(db, machine_id=machine_id, limit=limit)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post(
    "/telemetry",
    response_model=TelemetryRecordOut,
    status_code=status.HTTP_201_CREATED,
    summary="Emit a simulated IoT telemetry event into machine_telemetry Time-Series collection",
)
async def emit_telemetry(
    payload: TelemetryEmitRequest,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    ws_manager: WebSocketManager = Depends(_get_ws_manager),
) -> TelemetryRecordOut:
    try:
        return await simulator_service.emit_telemetry(db, ws_manager, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post(
    "/auto-cycle",
    response_model=AutoCycleResponse,
    summary="Run a fast compressed 6-step demo wash/dry cycle and reconcile actual telemetry utility cost",
)
async def run_auto_cycle(
    payload: AutoCycleRequest,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    ws_manager: WebSocketManager = Depends(_get_ws_manager),
) -> AutoCycleResponse:
    try:
        return await simulator_service.run_demo_auto_cycle(
            db,
            db_manager.redis,
            ws_manager,
            payload,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
