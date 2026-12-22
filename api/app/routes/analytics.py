"""Owner analytics, historical demo seed, and Baseline Statistical Forecast routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from pymongo.asynchronous.database import AsyncDatabase

from app.db import get_mongo_db
from app.schemas import (
    AnalyticsForecastOut,
    AnalyticsSummaryOut,
    HistoricalSeedRequest,
    HistoricalSeedResponse,
    MachineUsageSummaryOut,
    TemperatureAnalyticsOut,
)
from app.seed import seed_historical_demo_data
from app.services import analytics_service
from app.utils.owner_auth import require_owner_access

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get(
    "/summary",
    response_model=AnalyticsSummaryOut,
    summary="Operational KPIs, 2-tier utility margin, and Graceful Turnover metrics ($facet)",
)
async def get_analytics_summary(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> AnalyticsSummaryOut:
    return await analytics_service.get_summary(db)


@router.get(
    "/revenue-by-temperature",
    response_model=TemperatureAnalyticsOut,
    summary="Revenue, actual Telemetry kWh, utility cost, and gross margin by water temperature",
)
async def get_revenue_by_temperature(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> TemperatureAnalyticsOut:
    return await analytics_service.get_revenue_by_temperature(db)


@router.get(
    "/machine-usage",
    response_model=MachineUsageSummaryOut,
    summary="Per-machine cycle count ledger summary (BOOKING/SIMULATOR/SYNTHETIC) and recent cycle logs",
)
async def get_machine_usage(
    recent_limit: int = Query(default=20, ge=1, le=100),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> MachineUsageSummaryOut:
    return await analytics_service.get_machine_usage_summary(db, recent_limit=recent_limit)


@router.get(
    "/forecast",
    response_model=AnalyticsForecastOut,
    summary="Baseline Statistical Forecast (7-day seasonal WMA ± SD, peak hours, weather impact, maintenance)",
)
async def get_analytics_forecast(
    history_days: int = Query(default=90, ge=7, le=90),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> AnalyticsForecastOut:
    return await analytics_service.get_baseline_forecast(db, history_days=history_days)


@router.post(
    "/seed-history",
    response_model=HistoricalSeedResponse,
    dependencies=[Depends(require_owner_access)],
    summary="Seed 7–90 days of synthetic bookings, machine_cycle_logs, weather patterns, and telemetry",
)
async def seed_historical_analytics_demo(
    payload: HistoricalSeedRequest,
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> HistoricalSeedResponse:
    return await seed_historical_demo_data(
        db,
        days=payload.days,
        clear_existing_demo=payload.clear_existing_demo,
        include_weather_patterns=payload.include_weather_patterns,
    )
