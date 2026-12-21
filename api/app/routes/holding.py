"""Virtual Holding Locker / Basket Rack routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pymongo.asynchronous.database import AsyncDatabase

from app.db import get_mongo_db
from app.schemas import HoldingSlotAssignRequest, HoldingSlotCreate, HoldingSlotOut
from app.services import holding_service

router = APIRouter(prefix="/api/holding-slots", tags=["holding-slots"])


@router.get("", response_model=list[HoldingSlotOut], summary="List virtual holding basket slots")
async def list_holding_slots(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[HoldingSlotOut]:
    return await holding_service.list_holding_slots(db)


@router.post(
    "",
    response_model=HoldingSlotOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new holding basket slot",
)
async def create_holding_slot(
    payload: HoldingSlotCreate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotOut:
    return await holding_service.create_holding_slot(db, payload)


@router.post(
    "/assign",
    response_model=HoldingSlotOut,
    summary="Assign a booking to an empty holding slot (scaffold)",
)
async def assign_holding_slot(
    payload: HoldingSlotAssignRequest,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HoldingSlotOut:
    try:
        return await holding_service.assign_booking_to_holding_slot(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
