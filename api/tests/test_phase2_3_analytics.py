"""Phase 2 & Phase 3 tests: FLAT/TOU tariffs, 2-tier utility cost reconciliation,
Auto-Cycle telemetry simulation, and NumPy Baseline Statistical Forecast.
"""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from bson import ObjectId
import pytest

from app.db import TELEMETRY_COLLECTION
from app.schemas import (
    AutoCycleRequest,
    BookingCreate,
    BookingStatus,
    CostSource,
    ElectricityRateMode,
    MachineStatus,
    StoreSettingsOut,
    TariffApplied,
    WaterTemperature,
)
from app.services import booking_service, pricing_service, settings_service, simulator_service
from app.services.analytics_service import compute_weighted_7day_forecast
from app.services.ws_manager import WebSocketManager
from app.utils.serializers import decimal128_to_decimal, quantize_money, quantize_unit, utc_now

from tests.test_phase1_workflows import _FakeCollection, _FakeCursor, _FakeDb, _FakeRedis, _sample_machine_doc


class _TelemetryAggFakeCollection(_FakeCollection):
    """Extends _FakeCollection to support the reconcile_actual_cost aggregation pipeline."""

    async def aggregate(self, pipeline: list[dict[str, Any]]) -> _FakeCursor:
        _ = pipeline
        if not self.docs:
            return _FakeCursor([])
        total_kwh = sum(
            (decimal128_to_decimal(d.get("energy_kwh_delta", Decimal("0.0000"))) for d in self.docs),
            Decimal("0.0000"),
        )
        total_cost = sum(
            (decimal128_to_decimal(d.get("estimated_cost_delta_thb", Decimal("0.00"))) for d in self.docs),
            Decimal("0.00"),
        )
        return _FakeCursor(
            [
                {
                    "_id": None,
                    "points": len(self.docs),
                    "total_kwh": quantize_unit(total_kwh),
                    "total_elec_cost": quantize_money(total_cost),
                }
            ]
        )


def test_flat_and_tou_tariff_resolution_bangkok_schedule() -> None:
    now = utc_now()
    flat_settings = StoreSettingsOut(
        electricity_rate_mode=ElectricityRateMode.FLAT,
        flat_rate_per_kwh_thb=Decimal("4.5000"),
        tou_on_peak_rate_per_kwh_thb=Decimal("5.8000"),
        tou_off_peak_rate_per_kwh_thb=Decimal("2.6500"),
        water_rate_per_m3_thb=Decimal("22.0000"),
        updated_at=now,
    )
    rate, applied = settings_service.resolve_electricity_rate(flat_settings, now)
    assert rate == Decimal("4.5000")
    assert applied == TariffApplied.FLAT

    tou_settings = flat_settings.model_copy(
        update={"electricity_rate_mode": ElectricityRateMode.TOU}
    )

    # Monday 14:00 Asia/Bangkok == Monday 07:00 UTC -> ON-PEAK
    mon_on_peak_utc = datetime(2026, 12, 21, 7, 0, tzinfo=timezone.utc)
    rate_on, applied_on = settings_service.resolve_electricity_rate(tou_settings, mon_on_peak_utc)
    assert rate_on == Decimal("5.8000")
    assert applied_on == TariffApplied.TOU_ON_PEAK

    # Monday 23:00 Asia/Bangkok == Monday 16:00 UTC -> OFF-PEAK
    mon_off_peak_utc = datetime(2026, 12, 21, 16, 0, tzinfo=timezone.utc)
    rate_off, applied_off = settings_service.resolve_electricity_rate(tou_settings, mon_off_peak_utc)
    assert rate_off == Decimal("2.6500")
    assert applied_off == TariffApplied.TOU_OFF_PEAK

    # Saturday 14:00 Asia/Bangkok == Saturday 07:00 UTC -> OFF-PEAK all weekend
    sat_midday_utc = datetime(2026, 12, 26, 7, 0, tzinfo=timezone.utc)
    rate_wknd, applied_wknd = settings_service.resolve_electricity_rate(tou_settings, sat_midday_utc)
    assert rate_wknd == Decimal("2.6500")
    assert applied_wknd == TariffApplied.TOU_OFF_PEAK


def test_water_and_telemetry_decimal_formulas() -> None:
    # 75 liters at 22 THB/m3 -> (75/1000) * 22 = 1.65 THB
    assert pricing_service.calculate_water_cost_thb(Decimal("75"), Decimal("22")) == Decimal("1.65")

    # 3000W for 300s (5 min) = 0.2500 kWh; at 4.50 THB/kWh = 1.13 THB (ROUND_HALF_UP)
    kwh, cost = pricing_service.calculate_telemetry_energy_and_cost(
        Decimal("3000.0000"),
        300,
        Decimal("4.5000"),
    )
    assert kwh == Decimal("0.2500")
    assert cost == Decimal("1.13")


@pytest.mark.asyncio
async def test_auto_cycle_emits_telemetry_and_reconciles_tier2_actual_cost() -> None:
    machine = _sample_machine_doc()
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])
    db._collections[TELEMETRY_COLLECTION] = _TelemetryAggFakeCollection([])
    redis_fake = _FakeRedis()
    ws_manager = WebSocketManager()

    # Create booking so Auto-Cycle links to it and transitions RESERVED -> RUNNING -> WASH_COMPLETED
    booking = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(machine_id=machine_id, customer_alias="Nont", water_temp=WaterTemperature.HOT),
    )

    result = await simulator_service.run_demo_auto_cycle(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        AutoCycleRequest(
            machine_id=machine_id,
            water_temp=WaterTemperature.HOT,
            step_delay_ms=0,
            booking_id=booking.id,
        ),
    )

    assert result.steps_emitted == 6
    assert result.total_kwh > Decimal("1.0000")
    assert result.final_machine_status == MachineStatus.WASH_COMPLETED
    assert result.updated_booking_id == booking.id
    assert len(db[TELEMETRY_COLLECTION].docs) == 6
    assert db.machines.docs[0]["cycle_count"] == 43

    updated_booking = db.bookings.docs[0]
    assert updated_booking["status"] == BookingStatus.WASH_COMPLETED.value
    assert updated_booking["actual_cost"] is not None
    assert updated_booking["actual_cost"]["cost_source"] == CostSource.TELEMETRY.value
    assert decimal128_to_decimal(updated_booking["actual_cost"]["water_cost_thb"]) == Decimal("1.65")
    assert decimal128_to_decimal(updated_booking["actual_cost"]["gross_margin_thb"]) < Decimal("60.00")


def test_numpy_baseline_7day_forecast_decimal_safety_and_bounds() -> None:
    anchor = datetime(2026, 12, 22, 10, 0, tzinfo=settings_service.BANGKOK_TZ)

    # Empty history gracefully returns 7 zero-value points
    empty_points = compute_weighted_7day_forecast([], [], start_date_bkk=anchor)
    assert len(empty_points) == 7
    assert empty_points[0].projected_revenue_thb == Decimal("0.00")

    # 14-day history produces bounded ±1 SD projections with exact Decimal math
    revs = [Decimal(str(500 + i * 25)) for i in range(14)]
    costs = [Decimal(str(65 + i * 3)) for i in range(14)]
    points = compute_weighted_7day_forecast(revs, costs, start_date_bkk=anchor)

    assert len(points) == 7
    assert points[0].date == "2026-12-23"
    assert points[-1].date == "2026-12-29"
    for p in points:
        assert isinstance(p.projected_revenue_thb, Decimal)
        assert p.revenue_low_thb <= p.projected_revenue_thb <= p.revenue_high_thb
        assert p.projected_gross_margin_thb == p.projected_revenue_thb - p.projected_utility_cost_thb
