"""Owner analytics routes (placeholder contracts for MongoDB Aggregation Pipelines)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pymongo.asynchronous.database import AsyncDatabase

from app.db import get_mongo_db
from app.schemas import AnalyticsSummaryOut, TemperatureAnalyticsOut
from app.services import analytics_service

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get(
    "/summary",
    response_model=AnalyticsSummaryOut,
    summary="Operational KPI summary (scaffold aggregation)",
)
async def get_analytics_summary(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> AnalyticsSummaryOut:
    return await analytics_service.get_summary(db)


@router.get(
    "/revenue-by-temperature",
    response_model=TemperatureAnalyticsOut,
    summary="Revenue & estimated energy cost grouped by water temperature (scaffold)",
)
async def get_revenue_by_temperature(
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> TemperatureAnalyticsOut:
    return await analytics_service.get_revenue_by_temperature(db)
