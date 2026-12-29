"""Graceful Turnover Holding Basket / Smart Locker routes (`BASKET` default, `LOCKER` optional)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.asynchronous.database import AsyncDatabase

from app.db import DatabaseManager, get_db_manager, get_mongo_db
from app.schemas import (
    HoldingSlotAssignRequest,
    HoldingSlotAssignResponse,
    HoldingSlotCreate,
    HoldingSlotOut,
    HoldingSlotReleaseRequest,
    HoldingSlotReleaseResponse,
    HoldingSlotType,
)
from app.services import holding_service
from app.utils.owner_auth import require_owner_access

router = APIRouter(prefix="/api/holding-slots", tags=["holding-slots"])


@router.get("", response_model=list[HoldingSlotOut], summary="List polymorphic holding slots (BASKET / LOCKER)")
async def list_holding_slots(
    slot_type: HoldingSlotType | None = Query(default=None),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[HoldingSlotOut]:
    return await holding_service.list_holding_slots(db, slot_type=slot_type)


@router.post(
    "",
    response_model=HoldingSlotOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_owner_access)],
    summary="Create a new holding slot (defaults to BASKET; supports LOCKER)",
)
async def create_holding_slot(
    payload: HoldingSlotCreate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotOut:
    return await holding_service.create_holding_slot(db, payload)


@router.post(
    "/assign",
    response_model=HoldingSlotAssignResponse,
    dependencies=[Depends(require_owner_access)],
    summary="Atomically move a WASH_COMPLETED booking to a BASKET or LOCKER slot and release the machine",
)
async def assign_holding_slot(
    payload: HoldingSlotAssignRequest,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotAssignResponse:
    try:
        return await holding_service.assign_booking_to_holding_slot(
            db,
            payload,
            redis_client=db_manager.redis,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.post(
    "/{slot_code}/release",
    response_model=HoldingSlotReleaseResponse,
    summary="Release an occupied BASKET or LOCKER slot (verifies 4-digit PIN with Redis rate limit) and complete booking",
)
async def release_holding_slot(
    slot_code: str,
    payload: HoldingSlotReleaseRequest,
    request: Request,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotReleaseResponse:
    if payload.manual_override:
        await require_owner_access(request)
    return await holding_service.release_holding_slot(
        db,
        slot_code,
        payload,
        redis_client=db_manager.redis,
    )
