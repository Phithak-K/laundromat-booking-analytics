"""Owner analytics, historical demo seed, and Baseline Statistical Forecast routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pymongo.asynchronous.database import AsyncDatabase

from app.db import get_mongo_db
from app.schemas import (
    AnalyticsForecastOut,
    AnalyticsSummaryOut,
    AuditAction,
    AuditLogOut,
    CycleSource,
    HistoricalSeedRequest,
    HistoricalSeedResponse,
    MachineUsageSummaryOut,
    TemperatureAnalyticsOut,
)
from app.seed import seed_historical_demo_data
from app.services import analytics_service, audit_service, export_service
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


def _csv_response(content: bytes, filename: str) -> Response:
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get(
    "/audit-logs",
    response_model=list[AuditLogOut],
    summary="List recent immutable owner Audit Trail events (manual overrides, tariff & maintenance changes)",
)
async def get_audit_logs(
    action: AuditAction | None = Query(default=None),
    limit: int = Query(default=40, ge=1, le=200),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> list[AuditLogOut]:
    return await audit_service.list_audit_logs(db, action=action, limit=limit)


@router.get(
    "/export/cycle-logs.csv",
    dependencies=[Depends(require_owner_access)],
    summary="Export granular machine_cycle_logs ledger as UTF-8 BOM CSV (Excel Thai ready)",
)
async def export_cycle_logs_csv(
    days: int | None = Query(default=None, ge=1, le=365),
    source: CycleSource | None = Query(default=None),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> Response:
    content, filename = await export_service.export_cycle_logs_csv(
        db,
        days=days,
        source=source,
    )
    return _csv_response(content, filename)


@router.get(
    "/export/monthly-summary.csv",
    dependencies=[Depends(require_owner_access)],
    summary="Export monthly P&L accounting summary (revenue, utility cost, maintenance, net margin) CSV",
)
async def export_monthly_summary_csv(
    months: int = Query(default=12, ge=1, le=36),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> Response:
    content, filename = await export_service.export_monthly_summary_csv(db, months=months)
    return _csv_response(content, filename)


@router.get(
    "/export/maintenance-logs.csv",
    dependencies=[Depends(require_owner_access)],
    summary="Export machine maintenance & drum-cleaning service history CSV",
)
async def export_maintenance_logs_csv(
    machine_id: str | None = Query(default=None),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> Response:
    try:
        content, filename = await export_service.export_maintenance_logs_csv(
            db,
            machine_id=machine_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    return _csv_response(content, filename)
