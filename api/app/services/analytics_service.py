"""Owner analytics & Baseline Statistical Forecast service (MongoDB Aggregation + NumPy).

Implements:
  - Single-pass `$facet` Aggregation Pipeline for operational KPIs, 2-tier utility costs,
    gross margin, and Graceful Turnover wait-time metrics.
  - Water-temperature revenue vs. actual kWh/utility cost & gross margin breakdown.
  - Baseline Statistical Forecast (`GET /api/analytics/forecast`) using NumPy Weighted
    Moving Average + ±1 SD band, peak-hour `(day_of_week, hour)` demand, and machine
    maintenance day projections from `cycle_count`.
"""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from typing import Any

from bson.decimal128 import Decimal128
import numpy as np
from pymongo.asynchronous.database import AsyncDatabase

from app.db import TELEMETRY_COLLECTION
from app.schemas import (
    AnalyticsForecastOut,
    AnalyticsSummaryOut,
    BookingStatus,
    CongestionLevel,
    DailyForecastPoint,
    HoldingSlotStatus,
    MachineStatus,
    MachineType,
    MaintenanceProjection,
    PeakHourSlot,
    TemperatureAnalyticsOut,
    TemperatureBreakdownItem,
    WaterTemperature,
)
from app.services.settings_service import BANGKOK_TZ
from app.utils.serializers import (
    decimal128_to_decimal,
    object_id_to_str,
    quantize_money,
    quantize_unit,
    utc_now,
)

ACTIVE_BOOKING_STATUSES = [
    BookingStatus.RESERVED.value,
    BookingStatus.CHECKED_IN.value,
    BookingStatus.RUNNING.value,
    BookingStatus.WASH_COMPLETED.value,
    BookingStatus.MOVED_TO_HOLDING.value,
]
NON_CANCELLED_STATUSES = [
    BookingStatus.CANCELLED.value,
    BookingStatus.EXPIRED.value,
]
DAY_LABELS_TH: dict[int, str] = {
    1: "อาทิตย์",
    2: "จันทร์",
    3: "อังคาร",
    4: "พุธ",
    5: "พฤหัสบดี",
    6: "ศุกร์",
    7: "เสาร์",
}


def _safe_dec(val: Any, default: Decimal = Decimal("0.00")) -> Decimal:
    if val is None:
        return default
    if isinstance(val, float):
        return Decimal(str(round(val, 4)))
    return decimal128_to_decimal(val)


def compute_weighted_7day_forecast(
    daily_revenues: list[Decimal],
    daily_costs: list[Decimal],
    *,
    start_date_bkk: Any,
) -> list[DailyForecastPoint]:
    """Compute a transparent 7-day baseline forecast with NumPy Weighted Moving Average + ±1 SD band.

    Pure function (easily unit-tested without MongoDB) that converts NumPy floats safely
    back into quantized `Decimal` values.
    """
    if not daily_revenues:
        return [
            DailyForecastPoint(
                date=(start_date_bkk + timedelta(days=i)).strftime("%Y-%m-%d"),
                projected_revenue_thb=Decimal("0.00"),
                revenue_low_thb=Decimal("0.00"),
                revenue_high_thb=Decimal("0.00"),
                projected_utility_cost_thb=Decimal("0.00"),
                projected_gross_margin_thb=Decimal("0.00"),
            )
            for i in range(1, 8)
        ]

    rev_arr = np.array([float(v) for v in daily_revenues], dtype=np.float64)
    cost_arr = np.array([float(v) for v in daily_costs], dtype=np.float64)
    n = len(rev_arr)

    # Linearly increasing weights give recent days stronger influence
    weights = np.arange(1, n + 1, dtype=np.float64)
    weights /= weights.sum()

    wma_rev = float(np.dot(rev_arr, weights))
    wma_cost = float(np.dot(cost_arr, weights))
    std_rev = float(np.std(rev_arr)) if n > 1 else wma_rev * 0.15

    # Gentle damped linear trend (capped so small synthetic samples never explode)
    if n >= 3:
        x = np.arange(n, dtype=np.float64)
        slope_rev = float(np.polyfit(x, rev_arr, 1)[0])
        slope_cost = float(np.polyfit(x, cost_arr, 1)[0])
        # Damp slope to 35% to keep baseline conservative
        slope_rev = max(-wma_rev * 0.03, min(wma_rev * 0.03, slope_rev * 0.35))
        slope_cost = max(-wma_cost * 0.03, min(wma_cost * 0.03, slope_cost * 0.35))
    else:
        slope_rev = 0.0
        slope_cost = 0.0

    points: list[DailyForecastPoint] = []
    for day_offset in range(1, 8):
        proj_rev_f = max(0.0, wma_rev + slope_rev * day_offset)
        proj_cost_f = max(0.0, wma_cost + slope_cost * day_offset)
        low_rev_f = max(0.0, proj_rev_f - std_rev)
        high_rev_f = max(proj_rev_f, proj_rev_f + std_rev)

        proj_rev = quantize_money(Decimal(f"{proj_rev_f:.2f}"))
        proj_cost = quantize_money(Decimal(f"{proj_cost_f:.2f}"))
        low_rev = quantize_money(Decimal(f"{low_rev_f:.2f}"))
        high_rev = quantize_money(Decimal(f"{high_rev_f:.2f}"))
        proj_margin = quantize_money(proj_rev - proj_cost)

        points.append(
            DailyForecastPoint(
                date=(start_date_bkk + timedelta(days=day_offset)).strftime("%Y-%m-%d"),
                projected_revenue_thb=proj_rev,
                revenue_low_thb=low_rev,
                revenue_high_thb=high_rev,
                projected_utility_cost_thb=proj_cost,
                projected_gross_margin_thb=proj_margin,
            )
        )
    return points


async def get_summary(db: AsyncDatabase[dict[str, Any]]) -> AnalyticsSummaryOut:
    """Compute operational KPIs, 2-tier utility margin, and Graceful Turnover metrics via `$facet`."""
    now = utc_now()
    since_24h = now - timedelta(hours=24)

    total_machines = await db.machines.count_documents({})
    available_machines = await db.machines.count_documents({"status": MachineStatus.AVAILABLE.value})
    occupied_holding_slots = await db.holding_slots.count_documents(
        {"status": HoldingSlotStatus.OCCUPIED.value}
    )
    telemetry_points_24h = await db[TELEMETRY_COLLECTION].count_documents(
        {"timestamp": {"$gte": since_24h}}
    )

    facet_cursor = await db.bookings.aggregate(
        [
            {
                "$facet": {
                    "active": [
                        {"$match": {"status": {"$in": ACTIVE_BOOKING_STATUSES}}},
                        {"$count": "count"},
                    ],
                    "financials": [
                        {"$match": {"status": {"$nin": NON_CANCELLED_STATUSES}}},
                        {
                            "$group": {
                                "_id": None,
                                "gross_revenue_thb": {"$sum": "$pricing_snapshot.total_thb"},
                                "estimated_energy_cost_thb": {
                                    "$sum": "$pricing_snapshot.estimated_energy_cost_thb"
                                },
                                "actual_utility_cost_thb": {
                                    "$sum": {
                                        "$ifNull": [
                                            "$actual_cost.total_utility_cost_thb",
                                            "$pricing_snapshot.estimated_energy_cost_thb",
                                        ]
                                    }
                                },
                            }
                        },
                    ],
                    "turnover": [
                        {"$match": {"holding_moved_at": {"$ne": None}}},
                        {
                            "$project": {
                                "wait_minutes": {
                                    "$cond": [
                                        {
                                            "$and": [
                                                {"$ne": ["$picked_up_at", None]},
                                                {"$ne": ["$wash_completed_at", None]},
                                            ]
                                        },
                                        {
                                            "$divide": [
                                                {"$subtract": ["$picked_up_at", "$wash_completed_at"]},
                                                60000,
                                            ]
                                        },
                                        None,
                                    ]
                                }
                            }
                        },
                        {
                            "$group": {
                                "_id": None,
                                "transfer_count": {"$sum": 1},
                                "avg_wait_minutes": {"$avg": "$wait_minutes"},
                            }
                        },
                    ],
                }
            }
        ]
    )
    facet_rows = await facet_cursor.to_list(length=1)
    facet = facet_rows[0] if facet_rows else {}

    active_bookings = int(facet.get("active", [{}])[0].get("count", 0)) if facet.get("active") else 0

    fin_row = facet.get("financials", [None])[0] if facet.get("financials") else None
    gross_revenue = quantize_money(_safe_dec(fin_row.get("gross_revenue_thb"))) if fin_row else Decimal("0.00")
    est_energy = (
        quantize_money(_safe_dec(fin_row.get("estimated_energy_cost_thb"))) if fin_row else Decimal("0.00")
    )
    actual_utility = (
        quantize_money(_safe_dec(fin_row.get("actual_utility_cost_thb"))) if fin_row else Decimal("0.00")
    )
    gross_margin = quantize_money(gross_revenue - actual_utility)

    turn_row = facet.get("turnover", [None])[0] if facet.get("turnover") else None
    holding_transfer_count = int(turn_row.get("transfer_count", 0)) if turn_row else 0
    avg_wait_raw = turn_row.get("avg_wait_minutes") if turn_row else None
    avg_pickup_wait_minutes = (
        quantize_unit(_safe_dec(avg_wait_raw)) if avg_wait_raw is not None else None
    )

    return AnalyticsSummaryOut(
        generated_at=now,
        total_machines=total_machines,
        available_machines=available_machines,
        active_bookings=active_bookings,
        occupied_holding_slots=occupied_holding_slots,
        holding_transfer_count=holding_transfer_count,
        avg_pickup_wait_minutes=avg_pickup_wait_minutes,
        telemetry_points_24h=telemetry_points_24h,
        gross_revenue_thb=gross_revenue,
        estimated_energy_cost_thb=est_energy,
        actual_utility_cost_thb=actual_utility,
        gross_margin_thb=gross_margin,
        pipeline_status="live",
        todo_notes=[
            "Gross Margin = Customer Revenue - Actual Electricity (Telemetry/Fallback) - Estimated Water Cost.",
            "Excludes fixed monthly overhead (rent, internet, machine depreciation, and gas if using gas dryers).",
        ],
    )


async def get_revenue_by_temperature(db: AsyncDatabase[dict[str, Any]]) -> TemperatureAnalyticsOut:
    """Group non-cancelled bookings by water temperature comparing Tier-1 estimated vs Tier-2 actual cost."""
    now = utc_now()
    agg_cursor = await db.bookings.aggregate(
        [
            {"$match": {"status": {"$nin": NON_CANCELLED_STATUSES}}},
            {
                "$group": {
                    "_id": "$water_temp",
                    "booking_count": {"$sum": 1},
                    "gross_revenue_thb": {"$sum": "$pricing_snapshot.total_thb"},
                    "estimated_energy_cost_thb": {
                        "$sum": "$pricing_snapshot.estimated_energy_cost_thb"
                    },
                    "actual_kwh": {"$sum": {"$ifNull": ["$actual_cost.actual_kwh", Decimal128("0.0000")]}},
                    "actual_utility_cost_thb": {
                        "$sum": {
                            "$ifNull": [
                                "$actual_cost.total_utility_cost_thb",
                                "$pricing_snapshot.estimated_energy_cost_thb",
                            ]
                        }
                    },
                }
            },
        ]
    )
    rows = await agg_cursor.to_list(length=10)
    by_temp: dict[str, dict[str, Any]] = {str(row["_id"]): row for row in rows}

    items: list[TemperatureBreakdownItem] = []
    for temp in (WaterTemperature.COLD, WaterTemperature.WARM, WaterTemperature.HOT):
        row = by_temp.get(temp.value)
        if row is None:
            items.append(
                TemperatureBreakdownItem(
                    water_temp=temp,
                    booking_count=0,
                    gross_revenue_thb=Decimal("0.00"),
                    estimated_energy_cost_thb=Decimal("0.00"),
                    actual_kwh=Decimal("0.0000"),
                    actual_utility_cost_thb=Decimal("0.00"),
                    estimated_margin_thb=Decimal("0.00"),
                    gross_margin_thb=Decimal("0.00"),
                )
            )
        else:
            gross = quantize_money(_safe_dec(row["gross_revenue_thb"]))
            est_energy = quantize_money(_safe_dec(row["estimated_energy_cost_thb"]))
            actual_kwh = quantize_unit(_safe_dec(row.get("actual_kwh"), Decimal("0.0000")))
            actual_util = quantize_money(_safe_dec(row.get("actual_utility_cost_thb")))
            items.append(
                TemperatureBreakdownItem(
                    water_temp=temp,
                    booking_count=int(row["booking_count"]),
                    gross_revenue_thb=gross,
                    estimated_energy_cost_thb=est_energy,
                    actual_kwh=actual_kwh,
                    actual_utility_cost_thb=actual_util,
                    estimated_margin_thb=quantize_money(gross - est_energy),
                    gross_margin_thb=quantize_money(gross - actual_util),
                )
            )

    return TemperatureAnalyticsOut(
        generated_at=now,
        items=items,
        pipeline_status="live",
        todo_note="Reconciles Tier-1 estimated utility cost against Tier-2 actual Telemetry kWh + water cost per temperature.",
    )


async def get_baseline_forecast(
    db: AsyncDatabase[dict[str, Any]],
    *,
    history_days: int = 30,
) -> AnalyticsForecastOut:
    """Compute Baseline Statistical Forecast (7-day WMA, peak hours, maintenance projection)."""
    now_utc = utc_now()
    since_utc = now_utc - timedelta(days=history_days)
    now_bkk = now_utc.astimezone(BANGKOK_TZ)

    # 1) Daily revenue & utility cost aggregation (Asia/Bangkok calendar dates)
    daily_cursor = await db.bookings.aggregate(
        [
            {
                "$match": {
                    "created_at": {"$gte": since_utc},
                    "status": {"$nin": NON_CANCELLED_STATUSES},
                }
            },
            {
                "$group": {
                    "_id": {
                        "$dateToString": {
                            "format": "%Y-%m-%d",
                            "date": "$created_at",
                            "timezone": "+07:00",
                        }
                    },
                    "revenue_thb": {"$sum": "$pricing_snapshot.total_thb"},
                    "utility_cost_thb": {
                        "$sum": {
                            "$ifNull": [
                                "$actual_cost.total_utility_cost_thb",
                                "$pricing_snapshot.estimated_energy_cost_thb",
                            ]
                        }
                    },
                }
            },
            {"$sort": {"_id": 1}},
        ]
    )
    daily_rows = await daily_cursor.to_list(length=90)
    daily_revs = [quantize_money(_safe_dec(r["revenue_thb"])) for r in daily_rows]
    daily_costs = [quantize_money(_safe_dec(r["utility_cost_thb"])) for r in daily_rows]
    next_7_days = compute_weighted_7day_forecast(
        daily_revs,
        daily_costs,
        start_date_bkk=now_bkk,
    )

    # 2) Peak-hour demand aggregation by (day_of_week, hour) in Asia/Bangkok
    weeks_span = max(1, round(max(1, len(daily_rows)) / 7))
    peak_cursor = await db.bookings.aggregate(
        [
            {
                "$match": {
                    "created_at": {"$gte": since_utc},
                    "status": {"$nin": NON_CANCELLED_STATUSES},
                }
            },
            {
                "$project": {
                    "dow": {"$dayOfWeek": {"date": "$created_at", "timezone": "+07:00"}},
                    "hour": {"$hour": {"date": "$created_at", "timezone": "+07:00"}},
                }
            },
            {
                "$group": {
                    "_id": {"dow": "$dow", "hour": "$hour"},
                    "total_bookings": {"$sum": 1},
                }
            },
            {"$sort": {"total_bookings": -1}},
            {"$limit": 8},
        ]
    )
    peak_rows = await peak_cursor.to_list(length=8)
    max_total = int(peak_rows[0]["total_bookings"]) if peak_rows else 1
    peak_hours: list[PeakHourSlot] = []
    for row in peak_rows:
        dow = int(row["_id"]["dow"])
        hour = int(row["_id"]["hour"])
        total = int(row["total_bookings"])
        avg_val = quantize_unit(Decimal(total) / Decimal(weeks_span))
        ratio = total / max(1, max_total)
        level = (
            CongestionLevel.HIGH
            if ratio >= 0.75
            else CongestionLevel.MEDIUM
            if ratio >= 0.45
            else CongestionLevel.LOW
        )
        peak_hours.append(
            PeakHourSlot(
                day_of_week=dow,
                day_label=DAY_LABELS_TH.get(dow, str(dow)),
                hour=hour,
                avg_bookings=avg_val,
                congestion_level=level,
            )
        )

    # 3) Maintenance projection per machine from recent cycle velocity + `cycle_count`
    machine_usage_cursor = await db.bookings.aggregate(
        [
            {
                "$match": {
                    "created_at": {"$gte": since_utc},
                    "status": {"$nin": NON_CANCELLED_STATUSES},
                }
            },
            {"$group": {"_id": "$machine_id", "recent_cycles": {"$sum": 1}}},
        ]
    )
    usage_rows = await machine_usage_cursor.to_list(length=100)
    usage_by_machine: dict[str, int] = {
        object_id_to_str(row["_id"]): int(row["recent_cycles"]) for row in usage_rows
    }

    effective_days = max(1, len(daily_rows))
    machines = await db.machines.find({}).sort("code", 1).to_list(length=100)
    maintenance_projections: list[MaintenanceProjection] = []
    for m in machines:
        m_id = object_id_to_str(m["_id"])
        recent_cycles = usage_by_machine.get(m_id, 0)
        avg_per_day = quantize_unit(Decimal(recent_cycles) / Decimal(effective_days))
        cycle_count = int(m.get("cycle_count", 0))
        threshold = int(m.get("maintenance_threshold_cycles", 200))
        remaining_cycles = max(0, threshold - cycle_count)
        est_days: int | None = None
        if avg_per_day > Decimal("0.0000"):
            est_days = int((Decimal(remaining_cycles) / avg_per_day).to_integral_value())

        maintenance_projections.append(
            MaintenanceProjection(
                machine_code=str(m["code"]),
                machine_type=MachineType(m["machine_type"]),
                cycle_count=cycle_count,
                maintenance_threshold_cycles=threshold,
                avg_cycles_per_day=avg_per_day,
                estimated_days_remaining=est_days,
            )
        )

    return AnalyticsForecastOut(
        generated_at=now_utc,
        method="baseline_weighted_moving_average",
        history_days_used=len(daily_rows),
        caveat=(
            "Baseline Statistical Forecast (Weighted Moving Average ± 1 SD) computed from historical/seeded "
            "MongoDB records. Excludes external factors such as rain, public holidays, or exam seasons; "
            "recommended for real business decisions only after 2–3 months of live shop data."
        ),
        next_7_days=next_7_days,
        peak_hours=peak_hours,
        maintenance_projections=maintenance_projections,
    )
