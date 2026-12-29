"""Booking lifecycle routes with atomic hold locks, TTL sweep, and state transitions."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.asynchronous.database import AsyncDatabase

from app.config import Settings, get_settings
from app.db import DatabaseManager, get_db_manager, get_mongo_db
from app.schemas import (
    AuditAction,
    AuditSeverity,
    BookingCreate,
    BookingOut,
    BookingStatus,
    BookingTransitionRequest,
    CustomerUserOut,
    ExpireHoldsResponse,
)
from app.services import audit_service, booking_service
from app.services.auth_service import get_optional_customer_user, require_customer_user
from app.utils.owner_auth import is_owner_request, require_owner_access

router = APIRouter(prefix="/api/bookings", tags=["bookings"])


@router.get("", response_model=list[BookingOut], summary="List bookings (auto-expiring stale 5-minute holds)")
async def list_bookings(
    booking_status: BookingStatus | None = Query(default=None, alias="status"),
    mine: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: CustomerUserOut | None = Depends(get_optional_customer_user),
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[BookingOut]:
    user_id_filter = current_user.id if (mine and current_user is not None) else None
    return await booking_service.list_bookings(
        db,
        db_manager.redis,
        status_filter=booking_status,
        customer_user_id=user_id_filter,
        limit=limit,
    )


@router.post(
    "",
    response_model=BookingOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create a 5-minute held booking (requires customer login + sends confirmation email)",
)
async def create_booking(
    payload: BookingCreate,
    current_user: CustomerUserOut = Depends(require_customer_user),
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
            customer_user_id=current_user.id,
            customer_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.post(
    "/expire-holds",
    response_model=ExpireHoldsResponse,
    summary="Expire all unclaimed RESERVED bookings whose 5-minute TTL has elapsed",
)
async def expire_stale_holds(
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> ExpireHoldsResponse:
    return await booking_service.expire_stale_holds(db, db_manager.redis)


@router.patch(
    "/{booking_id}",
    response_model=BookingOut,
    summary="Transition booking status according to finite-state contract (booking owner or shop owner)",
)
async def transition_booking(
    booking_id: str,
    payload: BookingTransitionRequest,
    request: Request,
    current_user: CustomerUserOut | None = Depends(get_optional_customer_user),
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> BookingOut:
    owner_authorized = is_owner_request(request)
    if not owner_authorized and current_user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required: sign in as the booking owner or provide a valid X-Owner-Passcode header.",
        )
    try:
        return await booking_service.transition_booking_status(
            db,
            db_manager.redis,
            booking_id,
            payload,
            actor_user_id=current_user.id if current_user is not None else None,
            is_owner=owner_authorized,
            enforce_actor_check=True,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.post(
    "/{booking_id}/owner-cancel",
    response_model=BookingOut,
    dependencies=[Depends(require_owner_access)],
    summary="Cancel an active RESERVED or CHECKED_IN booking from /owner with audit logging",
)
async def owner_cancel_booking(
    booking_id: str,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> BookingOut:
    try:
        cancelled = await booking_service.transition_booking_status(
            db,
            db_manager.redis,
            booking_id,
            BookingTransitionRequest(target_status=BookingStatus.CANCELLED),
            is_owner=True,
            enforce_actor_check=True,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc

    await audit_service.record_audit_log(
        db,
        action=AuditAction.BOOKING_OWNER_CANCELLED,
        severity=AuditSeverity.MEDIUM,
        actor="OWNER",
        target_type="booking",
        target_id=cancelled.booking_code,
        summary=(
            f"เจ้าของร้านยกเลิกคิวจอง {cancelled.booking_code} "
            f"(ตู้ {cancelled.machine_code} · ลูกค้า {cancelled.customer_alias})"
        ),
        changes={
            "machine_code": cancelled.machine_code,
            "customer_alias": cancelled.customer_alias,
            "booking_mode": cancelled.booking_mode.value,
            "status": "CANCELLED",
        },
    )
    return cancelled
