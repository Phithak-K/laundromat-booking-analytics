"""Phase 2 & Phase 3 tests: FLAT/TOU tariffs, 2-tier utility cost reconciliation,
Auto-Cycle telemetry simulation, and NumPy Baseline Statistical Forecast.
"""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
import asyncio
from typing import Any

from bson import ObjectId
from fastapi import HTTPException
import pytest

from app.db import CYCLE_LOGS_COLLECTION, TELEMETRY_COLLECTION
from app.schemas import (
    AutoCycleRequest,
    BookingCreate,
    BookingStatus,
    CostSource,
    CycleSource,
    CycleStartItem,
    CycleTimingMode,
    ElectricityRateMode,
    MachineStatus,
    MultiCycleStartRequest,
    MultiCycleStopRequest,
    PaymentMethod,
    StoreSettingsOut,
    TariffApplied,
    TelemetryEventType,
    WaterTemperature,
    WeatherCondition,
)
from app.seed import seed_historical_demo_data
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


@pytest.mark.asyncio
async def test_concurrent_multi_machine_simulator_runner() -> None:
    m1 = _sample_machine_doc()
    m1["code"] = "W-10A"
    m2 = _sample_machine_doc()
    m2["code"] = "W-14A"

    db = _FakeDb(machines=[m1, m2])
    db._collections[TELEMETRY_COLLECTION] = _TelemetryAggFakeCollection([])
    redis_fake = _FakeRedis()
    ws_manager = WebSocketManager()
    manager = simulator_service.SimulatorCycleManager()

    start_res = await manager.start_cycles(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        MultiCycleStartRequest(
            cycles=[
                CycleStartItem(
                    machine_id=str(m1["_id"]),
                    water_temp=WaterTemperature.COLD,
                    step_delay_ms=10,
                ),
                CycleStartItem(
                    machine_id=str(m2["_id"]),
                    water_temp=WaterTemperature.HOT,
                    step_delay_ms=10,
                ),
            ]
        ),
    )

    assert len(start_res.started) == 2
    assert start_res.skipped_machine_ids == []

    # Allow concurrent background tasks to finish all 6 steps each
    await asyncio.sleep(0.25)

    assert manager.list_active() == []
    assert len(db[TELEMETRY_COLLECTION].docs) == 12
    assert db.machines.docs[0]["status"] == MachineStatus.WASH_COMPLETED.value
    assert db.machines.docs[1]["status"] == MachineStatus.WASH_COMPLETED.value
    assert db.machines.docs[0]["cycle_count"] == 43
    assert db.machines.docs[1]["cycle_count"] == 43
    assert len(db[CYCLE_LOGS_COLLECTION].docs) == 2
    assert {d["source"] for d in db[CYCLE_LOGS_COLLECTION].docs} == {CycleSource.SIMULATOR.value}


@pytest.mark.asyncio
async def test_realtime_mode_wall_clock_countdown_and_clean_stop() -> None:
    machine = _sample_machine_doc()
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])
    db._collections[TELEMETRY_COLLECTION] = _TelemetryAggFakeCollection([])
    redis_fake = _FakeRedis()
    ws_manager = WebSocketManager()
    manager = simulator_service.SimulatorCycleManager()

    res = await manager.start_cycles(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        MultiCycleStartRequest(
            cycles=[
                CycleStartItem(
                    machine_id=machine_id,
                    water_temp=WaterTemperature.WARM,
                    mode=CycleTimingMode.REALTIME,
                    duration_minutes=30,
                    realtime_tick_seconds=5,
                    weather_condition=WeatherCondition.RAINY,
                )
            ]
        ),
    )

    assert len(res.started) == 1
    info = res.started[0]
    assert info.mode == CycleTimingMode.REALTIME
    assert info.duration_seconds_total == 1800
    assert int(round((info.estimated_finish_at - info.started_at).total_seconds())) == 1800

    await asyncio.sleep(0.1)
    active = manager.list_active()
    assert len(active) == 1
    assert active[0].mode == CycleTimingMode.REALTIME
    assert 1790 <= active[0].remaining_seconds <= 1800
    assert len(db[TELEMETRY_COLLECTION].docs) >= 1

    stop_res = await manager.stop_cycles(MultiCycleStopRequest(machine_ids=[machine_id]))
    assert stop_res.stopped_machine_ids == [machine_id]
    assert manager.list_active() == []
    assert db.machines.docs[0]["status"] == MachineStatus.AVAILABLE.value


@pytest.mark.asyncio
async def test_90day_synthetic_history_generates_weather_and_syncs_cycle_counts() -> None:
    db = _FakeDb()
    db._collections[TELEMETRY_COLLECTION] = _TelemetryAggFakeCollection([])

    res = await seed_historical_demo_data(
        db,  # type: ignore[arg-type]
        days=90,
        clear_existing_demo=True,
        include_weather_patterns=True,
    )

    assert res.days_generated == 90
    assert res.bookings_inserted >= 500
    assert res.cycle_logs_inserted == res.bookings_inserted
    assert res.machines_cycle_counts_synced is True

    logged_weathers = {d["weather_condition"] for d in db[CYCLE_LOGS_COLLECTION].docs}
    assert logged_weathers == {
        WeatherCondition.SUNNY.value,
        WeatherCondition.CLOUDY.value,
        WeatherCondition.RAINY.value,
    }

    # Verify each machine's `cycle_count` matches its logged synthetic cycles
    total_machine_cycles = sum(int(m["cycle_count"]) for m in db.machines.docs)
    assert total_machine_cycles == res.cycle_logs_inserted


def test_seasonal_weekday_multipliers_boost_weekend_forecast() -> None:
    # Tuesday 2026-12-22 -> days +4 (Sat) and +5 (Sun)
    anchor = datetime(2026, 12, 22, 10, 0, tzinfo=settings_service.BANGKOK_TZ)
    revs = [Decimal("600.00") for _ in range(14)]
    costs = [Decimal("80.00") for _ in range(14)]
    multipliers = {0: 0.90, 1: 0.90, 2: 0.90, 3: 0.95, 4: 1.00, 5: 1.25, 6: 1.25}

    points = compute_weighted_7day_forecast(
        revs,
        costs,
        start_date_bkk=anchor,
        weekday_multipliers=multipliers,
    )
    wed_point = points[0]  # 2026-12-23 (Wed, factor 0.90)
    sat_point = points[3]  # 2026-12-26 (Sat, factor 1.25)
    assert sat_point.projected_revenue_thb > wed_point.projected_revenue_thb
    assert sat_point.projected_gross_margin_thb == sat_point.projected_revenue_thb - sat_point.projected_utility_cost_thb


@pytest.mark.asyncio
async def test_coin_payment_validation_change_calculation_and_unload_flow() -> None:
    machine = _sample_machine_doc()  # base 40 + hot 20 = 60 THB
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])
    db._collections[TELEMETRY_COLLECTION] = _TelemetryAggFakeCollection([])
    redis_fake = _FakeRedis()
    ws_manager = WebSocketManager()
    manager = simulator_service.SimulatorCycleManager()

    # 1) Underpaid coin insertion (30 THB < 60 THB) must be rejected with 422
    with pytest.raises(HTTPException) as exc_underpaid:
        await manager.start_cycles(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            ws_manager,
            MultiCycleStartRequest(
                cycles=[
                    CycleStartItem(
                        machine_id=machine_id,
                        water_temp=WaterTemperature.HOT,
                        mode=CycleTimingMode.DEMO,
                        step_delay_ms=5,
                        payment_method=PaymentMethod.COIN,
                        payment_inserted_thb=Decimal("30.00"),
                    )
                ]
            ),
        )
    assert exc_underpaid.value.status_code == 422

    # 2) Paying 100 THB for 60 THB HOT wash -> exact 40 THB change + logged to machine_cycle_logs
    start_res = await manager.start_cycles(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        MultiCycleStartRequest(
            cycles=[
                CycleStartItem(
                    machine_id=machine_id,
                    water_temp=WaterTemperature.HOT,
                    mode=CycleTimingMode.DEMO,
                    step_delay_ms=10,
                    payment_method=PaymentMethod.COIN,
                    payment_inserted_thb=Decimal("100.00"),
                )
            ]
        ),
    )
    assert start_res.started[0].required_amount_thb == Decimal("60.00")
    assert start_res.started[0].amount_inserted_thb == Decimal("100.00")
    assert start_res.started[0].change_returned_thb == Decimal("40.00")

    await asyncio.sleep(0.2)
    assert db.machines.docs[0]["status"] == MachineStatus.WASH_COMPLETED.value
    assert len(db[CYCLE_LOGS_COLLECTION].docs) == 1
    log_doc = db[CYCLE_LOGS_COLLECTION].docs[0]
    assert log_doc["payment_method"] == PaymentMethod.COIN.value
    assert decimal128_to_decimal(log_doc["amount_inserted_thb"]) == Decimal("100.00")
    assert decimal128_to_decimal(log_doc["change_returned_thb"]) == Decimal("40.00")

    # 3) Unloading finished laundry returns machine to AVAILABLE and emits DOOR_OPENED
    unload_res = await simulator_service.unload_machine_laundry(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        machine_id,
    )
    assert unload_res.machine.status == MachineStatus.AVAILABLE
    assert unload_res.door_event_emitted is True
    assert db[TELEMETRY_COLLECTION].docs[-1]["event_type"] == TelemetryEventType.DOOR_OPENED.value

    # 4) Unloading an already-AVAILABLE machine returns 409 Conflict
    with pytest.raises(HTTPException) as exc_already_free:
        await simulator_service.unload_machine_laundry(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            ws_manager,
            machine_id,
        )
    assert exc_already_free.value.status_code == 409


@pytest.mark.asyncio
async def test_booking_paid_start_auto_completes_and_logs_payment_details() -> None:
    machine = _sample_machine_doc()  # base 40 + warm 10 = 50 THB
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])
    db._collections[TELEMETRY_COLLECTION] = _TelemetryAggFakeCollection([])
    redis_fake = _FakeRedis()
    ws_manager = WebSocketManager()
    manager = simulator_service.SimulatorCycleManager()

    # Customer reserves -> checks in -> inserts 100 THB coin -> auto-runs -> finishes WASH_COMPLETED
    booking = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(machine_id=machine_id, customer_alias="Ploy", water_temp=WaterTemperature.WARM),
    )

    start_res = await manager.start_cycles(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        MultiCycleStartRequest(
            cycles=[
                CycleStartItem(
                    machine_id=machine_id,
                    water_temp=WaterTemperature.WARM,
                    mode=CycleTimingMode.DEMO,
                    step_delay_ms=10,
                    payment_method=PaymentMethod.COIN,
                    payment_inserted_thb=Decimal("100.00"),
                    booking_id=booking.id,
                )
            ]
        ),
    )
    assert start_res.started[0].required_amount_thb == Decimal("50.00")
    assert start_res.started[0].change_returned_thb == Decimal("50.00")

    await asyncio.sleep(0.25)

    assert db.bookings.docs[0]["status"] == BookingStatus.WASH_COMPLETED.value
    assert len(db[CYCLE_LOGS_COLLECTION].docs) == 1
    log_doc = db[CYCLE_LOGS_COLLECTION].docs[0]
    assert log_doc["source"] == CycleSource.BOOKING.value
    assert log_doc["payment_method"] == PaymentMethod.COIN.value
    assert decimal128_to_decimal(log_doc["amount_inserted_thb"]) == Decimal("100.00")
    assert decimal128_to_decimal(log_doc["change_returned_thb"]) == Decimal("50.00")

    # Unloading booked machine marks booking COMPLETED and machine AVAILABLE
    unload_res = await simulator_service.unload_machine_laundry(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        ws_manager,
        machine_id,
    )
    assert unload_res.machine.status == MachineStatus.AVAILABLE
    assert unload_res.completed_booking_id == booking.id
    assert db.bookings.docs[0]["status"] == BookingStatus.COMPLETED.value
