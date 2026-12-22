"""Store tariff & utility settings plus lightweight Owner Passcode verification routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pymongo.asynchronous.database import AsyncDatabase

from app.config import get_settings
from app.db import get_mongo_db
from app.schemas import (
    OwnerAuthStatusOut,
    OwnerAuthVerifyRequest,
    StoreSettingsOut,
    StoreSettingsUpdate,
)
from app.services import settings_service
from app.utils.owner_auth import (
    OWNER_PASSCODE_HEADER,
    require_owner_access,
    verify_owner_passcode,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("", response_model=StoreSettingsOut, summary="Get store electricity (FLAT/TOU) and water tariffs")
async def get_settings_route(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> StoreSettingsOut:
    return await settings_service.get_store_settings(db)


@router.patch(
    "",
    response_model=StoreSettingsOut,
    dependencies=[Depends(require_owner_access)],
    summary="Update store electricity (FLAT/TOU) and water tariffs (owner guard)",
)
async def update_settings_route(
    payload: StoreSettingsUpdate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> StoreSettingsOut:
    return await settings_service.update_store_settings(db, payload)


@router.get(
    "/owner-auth",
    response_model=OwnerAuthStatusOut,
    summary="Inspect owner auth enforcement mode (demo_unlocked vs strict_passcode)",
)
async def get_owner_auth_status(request: Request) -> OwnerAuthStatusOut:
    settings = get_settings()
    provided = request.headers.get(OWNER_PASSCODE_HEADER)
    is_valid = verify_owner_passcode(provided, settings.owner_passcode)
    authorized = is_valid if settings.enforce_owner_auth else (provided is None or is_valid)
    return OwnerAuthStatusOut(
        authorized=authorized,
        enforce_owner_auth=settings.enforce_owner_auth,
        mode="strict_passcode" if settings.enforce_owner_auth else "demo_unlocked",
    )


@router.post(
    "/verify-owner",
    response_model=OwnerAuthStatusOut,
    summary="Verify the 4-digit owner passcode via constant-time comparison",
)
async def verify_owner_route(payload: OwnerAuthVerifyRequest) -> OwnerAuthStatusOut:
    settings = get_settings()
    if not verify_owner_passcode(payload.passcode, settings.owner_passcode):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="รหัสผ่านเจ้าของร้านไม่ถูกต้อง (Demo PIN: 1234)",
        )
    return OwnerAuthStatusOut(
        authorized=True,
        enforce_owner_auth=settings.enforce_owner_auth,
        mode="strict_passcode" if settings.enforce_owner_auth else "demo_unlocked",
    )
