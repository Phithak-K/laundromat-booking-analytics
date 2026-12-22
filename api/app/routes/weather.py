"""Live weather route powered by OpenWeatherMap API + Redis 15-minute TTL cache."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from app.config import Settings, get_settings
from app.db import DatabaseManager, get_db_manager
from app.schemas import LiveWeatherOut
from app.services import weather_service

router = APIRouter(prefix="/api/weather", tags=["weather"])


@router.get(
    "/current",
    response_model=LiveWeatherOut,
    summary="Fetch live shop weather from OpenWeatherMap (cached in Redis for 15 minutes)",
)
async def get_current_weather_route(
    force_refresh: bool = Query(default=False),
    db_manager: DatabaseManager = Depends(get_db_manager),
    settings: Settings = Depends(get_settings),
) -> LiveWeatherOut:
    return await weather_service.get_current_weather(
        db_manager.redis,
        settings=settings,
        force_refresh=force_refresh,
    )
