"""Booking lifecycle routes with strict state-transition contract."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pymongo.asynchronous.database import AsyncDatabase

from app.config import Settings, get_settings
from app.db import DatabaseManager, get_db_manager, get_mongo_db
from app.schemas import (
    BookingCreate,
    BookingOut,
    BookingStatus,
    BookingTransitionRequest,
)
from app.services import booking_service

router = APIRouter(prefix="/api/bookings", tags=["bookings"])


@router.get("", response_model=list[BookingOut], summary="List bookings")
async def list_bookings(
    booking_status: BookingStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[BookingOut]:
    return await booking_service.list_bookings(db, status_filter=booking_status, limit=limit)


@router.post(
    "",
    response_model=BookingOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create a machine booking (scaffold reservation contract)",
)
async def create_booking(
    payload: BookingCreate,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    settings: Settings = Depends(get_settings),
) -> BookingOut:
    try:
        return await booking_service.create_booking(
            db,
            db_manager.redis,
            payload,
            hold_ttl_seconds=settings.hold_ttl_seconds,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.patch(
    "/{booking_id}",
    response_model=BookingOut,
    summary="Transition booking status according to finite-state contract",
)
async def transition_booking(
    booking_id: str,
    payload: BookingTransitionRequest,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> BookingOut:
    try:
        return await booking_service.transition_booking_status(db, booking_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
