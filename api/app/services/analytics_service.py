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
from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase

from app.db import CYCLE_LOGS_COLLECTION, TELEMETRY_COLLECTION
from app.schemas import (
    AnalyticsForecastOut,
    AnalyticsSummaryOut,
    BookingStatus,
    CongestionLevel,
    CycleSource,
    DailyForecastPoint,
    HoldingSlotStatus,
    MachineCycleLogOut,
    MachineStatus,
    MachineType,
    MachineUsageStatsItem,
    MachineUsageSummaryOut,
    MaintenanceProjection,
    PeakHourSlot,
    TemperatureAnalyticsOut,
    TemperatureBreakdownItem,
    WaterTemperature,
    WeatherCondition,
    WeatherDemandImpact,
)
from app.services.settings_service import BANGKOK_TZ
from app.utils.serializers import (
    decimal128_to_decimal,
    object_id_to_str,
    quantize_money,
    quantize_unit,
    serialize_mongo_doc,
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
    weekday_multipliers: dict[int, float] | None = None,
) -> list[DailyForecastPoint]:
    """Compute a transparent 7-day baseline forecast with NumPy Weighted Moving Average + ±1 SD band.

    Optional `weekday_multipliers` (keyed by Python weekday 0=Mon..6=Sun) applies gentle
    day-of-week seasonality learned from multi-week history (clamped to 0.80..1.30).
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
        slope_rev = max(-wma_rev * 0.03, min(wma_rev * 0.03, slope_rev * 0.35))
        slope_cost = max(-wma_cost * 0.03, min(wma_cost * 0.03, slope_cost * 0.35))
    else:
        slope_rev = 0.0
        slope_cost = 0.0

    points: list[DailyForecastPoint] = []
    for day_offset in range(1, 8):
        target_dt = start_date_bkk + timedelta(days=day_offset)
        seasonal_factor = 1.0
        if weekday_multipliers:
            raw_factor = weekday_multipliers.get(target_dt.weekday(), 1.0)
            seasonal_factor = max(0.80, min(1.30, raw_factor))

        proj_rev_f = max(0.0, (wma_rev + slope_rev * day_offset) * seasonal_factor)
        proj_cost_f = max(0.0, (wma_cost + slope_cost * day_offset) * seasonal_factor)
        low_rev_f = max(0.0, proj_rev_f - std_rev)
        high_rev_f = max(proj_rev_f, proj_rev_f + std_rev)

        proj_rev = quantize_money(Decimal(f"{proj_rev_f:.2f}"))
        proj_cost = quantize_money(Decimal(f"{proj_cost_f:.2f}"))
        low_rev = quantize_money(Decimal(f"{low_rev_f:.2f}"))
        high_rev = quantize_money(Decimal(f"{high_rev_f:.2f}"))
        proj_margin = quantize_money(proj_rev - proj_cost)

        points.append(
            DailyForecastPoint(
                date=target_dt.strftime("%Y-%m-%d"),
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

    # Use `machine_cycle_logs` as single financial source of truth when populated so KPIs,
    # temperature breakdown, machine usage ledger, and forecast stay 100% consistent across
    # BOOKING + walk-in SIMULATOR + SYNTHETIC_HISTORY cycles.
    cycle_log_count = await db[CYCLE_LOGS_COLLECTION].count_documents({})
    if cycle_log_count > 0:
        ledger_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
            [
                {
                    "$group": {
                        "_id": None,
                        "gross_revenue_thb": {"$sum": "$revenue_thb"},
                        "actual_utility_cost_thb": {"$sum": "$total_utility_cost_thb"},
                    }
                }
            ]
        )
        ledger_rows = await ledger_cursor.to_list(length=1)
        fin_row = ledger_rows[0] if ledger_rows else None
        gross_revenue = (
            quantize_money(_safe_dec(fin_row.get("gross_revenue_thb"))) if fin_row else Decimal("0.00")
        )
        actual_utility = (
            quantize_money(_safe_dec(fin_row.get("actual_utility_cost_thb")))
            if fin_row
            else Decimal("0.00")
        )
        est_energy = actual_utility
    else:
        fin_row = facet.get("financials", [None])[0] if facet.get("financials") else None
        gross_revenue = (
            quantize_money(_safe_dec(fin_row.get("gross_revenue_thb"))) if fin_row else Decimal("0.00")
        )
        est_energy = (
            quantize_money(_safe_dec(fin_row.get("estimated_energy_cost_thb")))
            if fin_row
            else Decimal("0.00")
        )
        actual_utility = (
            quantize_money(_safe_dec(fin_row.get("actual_utility_cost_thb")))
            if fin_row
            else Decimal("0.00")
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
        methodology_notes=[
            "Gross Margin = Customer Revenue - Actual Electricity (Telemetry/Fallback) - Estimated Water Cost.",
            "Excludes fixed monthly overhead (rent, internet, machine depreciation, and gas if using gas dryers).",
        ],
    )


async def get_revenue_by_temperature(db: AsyncDatabase[dict[str, Any]]) -> TemperatureAnalyticsOut:
    """Group completed cycles by water temperature using `machine_cycle_logs` (or fallback `bookings`)."""
    now = utc_now()
    cycle_log_count = await db[CYCLE_LOGS_COLLECTION].count_documents({})
    if cycle_log_count > 0:
        agg_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
            [
                {
                    "$group": {
                        "_id": "$water_temp",
                        "booking_count": {"$sum": 1},
                        "gross_revenue_thb": {"$sum": "$revenue_thb"},
                        "estimated_energy_cost_thb": {"$sum": "$total_utility_cost_thb"},
                        "actual_kwh": {"$sum": "$energy_kwh"},
                        "actual_utility_cost_thb": {"$sum": "$total_utility_cost_thb"},
                    }
                }
            ]
        )
    else:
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
                        "actual_kwh": {
                            "$sum": {"$ifNull": ["$actual_cost.actual_kwh", Decimal128("0.0000")]}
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
        methodology_note="Reconciles Tier-1 estimated utility cost against Tier-2 actual Telemetry kWh + water cost per temperature.",
    )


async def get_machine_usage_summary(
    db: AsyncDatabase[dict[str, Any]],
    *,
    recent_limit: int = 20,
) -> MachineUsageSummaryOut:
    """Aggregate per-machine cycle counts, sources, temperatures, and recent ledger logs."""
    now = utc_now()
    total_logged_cycles = await db[CYCLE_LOGS_COLLECTION].count_documents({})

    agg_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
        [
            {
                "$group": {
                    "_id": "$machine_id",
                    "logged_cycles": {"$sum": 1},
                    "booking_cycles": {
                        "$sum": {"$cond": [{"$eq": ["$source", CycleSource.BOOKING.value]}, 1, 0]}
                    },
                    "simulator_cycles": {
                        "$sum": {"$cond": [{"$eq": ["$source", CycleSource.SIMULATOR.value]}, 1, 0]}
                    },
                    "synthetic_cycles": {
                        "$sum": {
                            "$cond": [
                                {"$eq": ["$source", CycleSource.SYNTHETIC_HISTORY.value]},
                                1,
                                0,
                            ]
                        }
                    },
                    "cold_cycles": {
                        "$sum": {"$cond": [{"$eq": ["$water_temp", WaterTemperature.COLD.value]}, 1, 0]}
                    },
                    "warm_cycles": {
                        "$sum": {"$cond": [{"$eq": ["$water_temp", WaterTemperature.WARM.value]}, 1, 0]}
                    },
                    "hot_cycles": {
                        "$sum": {"$cond": [{"$eq": ["$water_temp", WaterTemperature.HOT.value]}, 1, 0]}
                    },
                    "total_kwh": {"$sum": "$energy_kwh"},
                    "total_revenue_thb": {"$sum": "$revenue_thb"},
                    "total_utility_cost_thb": {"$sum": "$total_utility_cost_thb"},
                    "last_used_at": {"$max": "$completed_at"},
                }
            }
        ]
    )
    agg_rows = await agg_cursor.to_list(length=100)
    stats_by_machine: dict[str, dict[str, Any]] = {
        object_id_to_str(row["_id"]): row for row in agg_rows
    }

    machines = await db.machines.find({}).sort("code", 1).to_list(length=100)
    machine_items: list[MachineUsageStatsItem] = []
    for m in machines:
        m_id = object_id_to_str(m["_id"])
        row = stats_by_machine.get(m_id)
        logged_cycles = int(row["logged_cycles"]) if row else 0
        total_rev = (
            quantize_money(_safe_dec(row.get("total_revenue_thb"))) if row else Decimal("0.00")
        )
        total_util = (
            quantize_money(_safe_dec(row.get("total_utility_cost_thb"))) if row else Decimal("0.00")
        )
        total_margin = quantize_money(total_rev - total_util)
        avg_rev = (
            quantize_money(total_rev / Decimal(logged_cycles))
            if logged_cycles > 0
            else Decimal("0.00")
        )
        cycle_count = int(m.get("cycle_count", 0))
        last_maint_cycles = int(m.get("last_maintained_cycle_count", 0))
        machine_items.append(
            MachineUsageStatsItem(
                machine_id=m_id,
                machine_code=str(m["code"]),
                machine_type=MachineType(m["machine_type"]),
                capacity_kg=int(m["capacity_kg"]),
                cycle_count=cycle_count,
                last_maintained_cycle_count=last_maint_cycles,
                cycles_since_maintenance=max(0, cycle_count - last_maint_cycles),
                logged_cycles=logged_cycles,
                booking_cycles=int(row["booking_cycles"]) if row else 0,
                simulator_cycles=int(row["simulator_cycles"]) if row else 0,
                synthetic_cycles=int(row["synthetic_cycles"]) if row else 0,
                cold_cycles=int(row["cold_cycles"]) if row else 0,
                warm_cycles=int(row["warm_cycles"]) if row else 0,
                hot_cycles=int(row["hot_cycles"]) if row else 0,
                total_kwh=quantize_unit(_safe_dec(row.get("total_kwh"), Decimal("0.0000")))
                if row
                else Decimal("0.0000"),
                total_revenue_thb=total_rev,
                total_utility_cost_thb=total_util,
                total_gross_margin_thb=total_margin,
                avg_revenue_per_cycle_thb=avg_rev,
                maintenance_threshold_cycles=int(m.get("maintenance_threshold_cycles", 200)),
                last_used_at=row.get("last_used_at") if row else None,
            )
        )

    recent_docs = (
        await db[CYCLE_LOGS_COLLECTION]
        .find({})
        .sort("completed_at", DESCENDING)
        .limit(recent_limit)
        .to_list(length=recent_limit)
    )
    recent_logs = [MachineCycleLogOut.model_validate(serialize_mongo_doc(d)) for d in recent_docs]

    return MachineUsageSummaryOut(
        generated_at=now,
        total_logged_cycles=total_logged_cycles,
        machines=machine_items,
        recent_logs=recent_logs,
    )


async def get_baseline_forecast(
    db: AsyncDatabase[dict[str, Any]],
    *,
    history_days: int = 90,
) -> AnalyticsForecastOut:
    """Compute Baseline Statistical Forecast from `machine_cycle_logs` (or fallback `bookings`).

    Includes:
      - 7-day NumPy Weighted Moving Average + Day-of-Week Seasonality + ±1 SD band
      - Peak-hour demand by `(day_of_week, hour)` in Asia/Bangkok
      - Weather demand impact (`SUNNY` / `CLOUDY` / `RAINY` dryer surge analysis)
      - Machine maintenance countdown from `cycle_count` + recent cycle velocity
    """
    now_utc = utc_now()
    since_utc = now_utc - timedelta(days=history_days)
    now_bkk = now_utc.astimezone(BANGKOK_TZ)

    cycle_log_count = await db[CYCLE_LOGS_COLLECTION].count_documents(
        {"completed_at": {"$gte": since_utc}}
    )
    use_cycle_logs = cycle_log_count > 0

    if use_cycle_logs:
        daily_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
            [
                {"$match": {"completed_at": {"$gte": since_utc}}},
                {
                    "$group": {
                        "_id": {
                            "$dateToString": {
                                "format": "%Y-%m-%d",
                                "date": "$started_at",
                                "timezone": "+07:00",
                            }
                        },
                        "dow": {"$first": {"$dayOfWeek": {"date": "$started_at", "timezone": "+07:00"}}},
                        "cycles": {"$sum": 1},
                        "revenue_thb": {"$sum": "$revenue_thb"},
                        "utility_cost_thb": {"$sum": "$total_utility_cost_thb"},
                    }
                },
                {"$sort": {"_id": 1}},
            ]
        )
        daily_rows = await daily_cursor.to_list(length=120)
        total_cycles_analyzed = sum(int(r.get("cycles", 0)) for r in daily_rows)
    else:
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
                        "dow": {"$first": {"$dayOfWeek": {"date": "$created_at", "timezone": "+07:00"}}},
                        "cycles": {"$sum": 1},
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
        daily_rows = await daily_cursor.to_list(length=120)
        total_cycles_analyzed = sum(int(r.get("cycles", 0)) for r in daily_rows)

    daily_revs = [quantize_money(_safe_dec(r["revenue_thb"])) for r in daily_rows]
    daily_costs = [quantize_money(_safe_dec(r["utility_cost_thb"])) for r in daily_rows]

    # Learn gentle day-of-week seasonality when >= 14 calendar days are available
    weekday_multipliers: dict[int, float] | None = None
    if len(daily_rows) >= 14:
        overall_mean = float(np.mean([float(v) for v in daily_revs])) if daily_revs else 0.0
        if overall_mean > 0:
            by_py_weekday: dict[int, list[float]] = {}
            for row, rev_val in zip(daily_rows, daily_revs, strict=True):
                mongo_dow = int(row.get("dow", 1))
                # Convert MongoDB $dayOfWeek (1=Sun..7=Sat) -> Python weekday (0=Mon..6=Sun)
                py_wd = 6 if mongo_dow == 1 else mongo_dow - 2
                by_py_weekday.setdefault(py_wd, []).append(float(rev_val))
            weekday_multipliers = {
                wd: (float(np.mean(vals)) / overall_mean)
                for wd, vals in by_py_weekday.items()
                if vals
            }

    next_7_days = compute_weighted_7day_forecast(
        daily_revs,
        daily_costs,
        start_date_bkk=now_bkk,
        weekday_multipliers=weekday_multipliers,
    )

    # 2) Peak-hour demand aggregation by (day_of_week, hour) in Asia/Bangkok
    weeks_span = max(1, round(max(1, len(daily_rows)) / 7))
    if use_cycle_logs:
        peak_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
            [
                {"$match": {"completed_at": {"$gte": since_utc}}},
                {
                    "$project": {
                        "dow": {"$dayOfWeek": {"date": "$started_at", "timezone": "+07:00"}},
                        "hour": {"$hour": {"date": "$started_at", "timezone": "+07:00"}},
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
    else:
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

    # 3) Weather Demand Impact Breakdown from `machine_cycle_logs`
    weather_impact: list[WeatherDemandImpact] = []
    if use_cycle_logs:
        weather_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
            [
                {"$match": {"completed_at": {"$gte": since_utc}}},
                {
                    "$group": {
                        "_id": {
                            "weather": "$weather_condition",
                            "date": {
                                "$dateToString": {
                                    "format": "%Y-%m-%d",
                                    "date": "$started_at",
                                    "timezone": "+07:00",
                                }
                            },
                        },
                        "day_cycles": {"$sum": 1},
                        "day_dryers": {
                            "$sum": {
                                "$cond": [{"$eq": ["$machine_type", MachineType.DRYER.value]}, 1, 0]
                            }
                        },
                        "day_revenue": {"$sum": "$revenue_thb"},
                    }
                },
                {
                    "$group": {
                        "_id": "$_id.weather",
                        "days_observed": {"$sum": 1},
                        "total_cycles": {"$sum": "$day_cycles"},
                        "total_dryers": {"$sum": "$day_dryers"},
                        "total_revenue": {"$sum": "$day_revenue"},
                    }
                },
            ]
        )
        w_rows = await weather_cursor.to_list(length=5)
        by_weather = {str(r["_id"]): r for r in w_rows}
        for cond in (WeatherCondition.SUNNY, WeatherCondition.CLOUDY, WeatherCondition.RAINY):
            w_row = by_weather.get(cond.value)
            if w_row is None:
                continue
            d_obs = max(1, int(w_row["days_observed"]))
            t_cyc = int(w_row["total_cycles"])
            t_dry = int(w_row["total_dryers"])
            t_rev = _safe_dec(w_row["total_revenue"])
            weather_impact.append(
                WeatherDemandImpact(
                    weather_condition=cond,
                    days_observed=d_obs,
                    avg_cycles_per_day=quantize_unit(Decimal(t_cyc) / Decimal(d_obs)),
                    dryer_share_pct=quantize_unit(
                        (Decimal(t_dry) * Decimal("100")) / Decimal(max(1, t_cyc))
                    ),
                    avg_daily_revenue_thb=quantize_money(t_rev / Decimal(d_obs)),
                )
            )

    # 4) Maintenance projection per machine from recent cycle velocity + `cycle_count`
    if use_cycle_logs:
        machine_usage_cursor = await db[CYCLE_LOGS_COLLECTION].aggregate(
            [
                {"$match": {"completed_at": {"$gte": since_utc}}},
                {"$group": {"_id": "$machine_id", "recent_cycles": {"$sum": 1}}},
            ]
        )
    else:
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
        last_maint_cycles = int(m.get("last_maintained_cycle_count", 0))
        cycles_since_maintenance = max(0, cycle_count - last_maint_cycles)
        threshold = int(m.get("maintenance_threshold_cycles", 200))
        remaining_cycles = max(0, threshold - cycles_since_maintenance)
        est_days: int | None = None
        if avg_per_day > Decimal("0.0000"):
            est_days = int((Decimal(remaining_cycles) / avg_per_day).to_integral_value())

        maintenance_projections.append(
            MaintenanceProjection(
                machine_id=m_id,
                machine_code=str(m["code"]),
                machine_type=MachineType(m["machine_type"]),
                cycle_count=cycle_count,
                last_maintained_cycle_count=last_maint_cycles,
                cycles_since_maintenance=cycles_since_maintenance,
                last_maintained_at=m.get("last_maintained_at"),
                maintenance_threshold_cycles=threshold,
                avg_cycles_per_day=avg_per_day,
                estimated_days_remaining=est_days,
            )
        )

    return AnalyticsForecastOut(
        generated_at=now_utc,
        method=(
            "baseline_weighted_moving_average_seasonal"
            if weekday_multipliers
            else "baseline_weighted_moving_average"
        ),
        history_days_used=len(daily_rows),
        total_cycles_analyzed=total_cycles_analyzed,
        caveat=(
            "Baseline Statistical Forecast (Weighted Moving Average + Day-of-Week Seasonality ± 1 SD) "
            "computed from `machine_cycle_logs` (combining real runs and synthetic historical records up to 90 days). "
            "For production investment decisions, replace synthetic history with 2–3+ months of live shop data."
        ),
        next_7_days=next_7_days,
        peak_hours=peak_hours,
        weather_impact=weather_impact,
        maintenance_projections=maintenance_projections,
    )
