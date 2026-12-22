"""Store tariff & utility settings routes (`GET /api/settings`, `PATCH /api/settings`)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pymongo.asynchronous.database import AsyncDatabase

from app.db import get_mongo_db
from app.schemas import StoreSettingsOut, StoreSettingsUpdate
from app.services import settings_service

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("", response_model=StoreSettingsOut, summary="Get store electricity (FLAT/TOU) and water tariffs")
async def get_settings_route(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> StoreSettingsOut:
    return await settings_service.get_store_settings(db)


@router.patch("", response_model=StoreSettingsOut, summary="Update store electricity (FLAT/TOU) and water tariffs")
async def update_settings_route(
    payload: StoreSettingsUpdate,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> StoreSettingsOut:
    return await settings_service.update_store_settings(db, payload)
