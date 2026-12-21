"""Virtual Holding Basket / Smart Locker routes (`BASKET` default, `LOCKER` optional)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pymongo.asynchronous.database import AsyncDatabase

from app.db import get_mongo_db
from app.schemas import (
    HoldingSlotAssignRequest,
    HoldingSlotCreate,
    HoldingSlotOut,
    HoldingSlotType,
)
from app.services import holding_service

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
    summary="Create a new holding slot (defaults to BASKET; supports LOCKER)",
)
async def create_holding_slot(
    payload: HoldingSlotCreate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotOut:
    return await holding_service.create_holding_slot(db, payload)


@router.post(
    "/assign",
    response_model=HoldingSlotOut,
    summary="Assign a booking to an empty BASKET or LOCKER slot (scaffold)",
)
async def assign_holding_slot(
    payload: HoldingSlotAssignRequest,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotOut:
    try:
        return await holding_service.assign_booking_to_holding_slot(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
