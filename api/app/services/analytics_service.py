"""Owner analytics service scaffold using MongoDB Aggregation Pipelines.

TODO(nosql-analytics):
  - Expand `get_summary` into a multi-facet `$facet` Aggregation Pipeline with date-window filtering.
  - Reconcile booking revenue against actual `machine_telemetry` Time-Series kWh measurements.
  - Add peak-hour utilization heatmap (`$dateToParts` + `$group` by hour/day-of-week).
  - Add NumPy-powered demand & utility cost forecasting endpoint using historical buckets.
"""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from typing import Any

from pymongo.asynchronous.database import AsyncDatabase

from app.db import TELEMETRY_COLLECTION
from app.schemas import (
    AnalyticsSummaryOut,
    BookingStatus,
    HoldingSlotStatus,
    MachineStatus,
    TemperatureAnalyticsOut,
    TemperatureBreakdownItem,
    WaterTemperature,
)
from app.utils.serializers import decimal128_to_decimal, quantize_money, utc_now

ACTIVE_BOOKING_STATUSES = [
    BookingStatus.RESERVED.value,
    BookingStatus.CHECKED_IN.value,
    BookingStatus.RUNNING.value,
    BookingStatus.WASH_COMPLETED.value,
    BookingStatus.MOVED_TO_HOLDING.value,
]


async def get_summary(db: AsyncDatabase[dict[str, Any]]) -> AnalyticsSummaryOut:
    """Return high-level operational counts and starter Decimal128 revenue/cost sums."""
    now = utc_now()
    since_24h = now - timedelta(hours=24)

    total_machines = await db.machines.count_documents({})
    available_machines = await db.machines.count_documents({"status": MachineStatus.AVAILABLE.value})
    active_bookings = await db.bookings.count_documents({"status": {"$in": ACTIVE_BOOKING_STATUSES}})
    occupied_holding_slots = await db.holding_slots.count_documents(
        {"status": HoldingSlotStatus.OCCUPIED.value}
    )
    telemetry_points_24h = await db[TELEMETRY_COLLECTION].count_documents(
        {"timestamp": {"$gte": since_24h}}
    )

    # Starter single-stage Decimal128 aggregation (to be expanded into $facet pipelines)
    agg_cursor = await db.bookings.aggregate(
        [
            {"$match": {"status": {"$nin": [BookingStatus.CANCELLED.value, BookingStatus.EXPIRED.value]}}},
            {
                "$group": {
                    "_id": None,
                    "gross_revenue_thb": {"$sum": "$pricing_snapshot.total_thb"},
                    "estimated_energy_cost_thb": {"$sum": "$pricing_snapshot.estimated_energy_cost_thb"},
                }
            },
        ]
    )
    agg_rows = await agg_cursor.to_list(length=1)

    gross_revenue = Decimal("0.00")
    estimated_energy_cost = Decimal("0.00")
    if agg_rows:
        gross_revenue = quantize_money(decimal128_to_decimal(agg_rows[0]["gross_revenue_thb"]))
        estimated_energy_cost = quantize_money(
            decimal128_to_decimal(agg_rows[0]["estimated_energy_cost_thb"])
        )

    return AnalyticsSummaryOut(
        generated_at=now,
        total_machines=total_machines,
        available_machines=available_machines,
        active_bookings=active_bookings,
        occupied_holding_slots=occupied_holding_slots,
        telemetry_points_24h=telemetry_points_24h,
        gross_revenue_thb=gross_revenue,
        estimated_energy_cost_thb=estimated_energy_cost,
        pipeline_status="scaffold",
        todo_notes=[
            "TODO: Replace starter counts with multi-facet MongoDB Aggregation Pipeline + date range filter.",
            "TODO: Reconcile estimated energy cost against actual machine_telemetry Time-Series kWh readings.",
            "TODO: Add hourly utilization heatmap and NumPy demand forecast.",
        ],
    )


async def get_revenue_by_temperature(db: AsyncDatabase[dict[str, Any]]) -> TemperatureAnalyticsOut:
    """Group non-cancelled bookings by water temperature using Decimal128 aggregation."""
    now = utc_now()
    agg_cursor = await db.bookings.aggregate(
        [
            {"$match": {"status": {"$nin": [BookingStatus.CANCELLED.value, BookingStatus.EXPIRED.value]}}},
            {
                "$group": {
                    "_id": "$water_temp",
                    "booking_count": {"$sum": 1},
                    "gross_revenue_thb": {"$sum": "$pricing_snapshot.total_thb"},
                    "estimated_energy_cost_thb": {"$sum": "$pricing_snapshot.estimated_energy_cost_thb"},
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
                    estimated_margin_thb=Decimal("0.00"),
                )
            )
        else:
            gross = quantize_money(decimal128_to_decimal(row["gross_revenue_thb"]))
            energy = quantize_money(decimal128_to_decimal(row["estimated_energy_cost_thb"]))
            margin = quantize_money(gross - energy)
            items.append(
                TemperatureBreakdownItem(
                    water_temp=temp,
                    booking_count=int(row["booking_count"]),
                    gross_revenue_thb=gross,
                    estimated_energy_cost_thb=energy,
                    estimated_margin_thb=margin,
                )
            )

    return TemperatureAnalyticsOut(
        generated_at=now,
        items=items,
        pipeline_status="scaffold",
        todo_note=(
            "TODO: Join with machine_telemetry Time-Series energy readings via $lookup/$unionWith "
            "to compute actual heating electricity margin per water temperature."
        ),
    )
