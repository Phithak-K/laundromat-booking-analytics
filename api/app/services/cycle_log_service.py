"""Immutable machine cycle ledger service (`machine_cycle_logs`).

Records every completed machine run — whether from customer bookings (`BOOKING`),
live/demo simulator runs (`SIMULATOR`), or generated historical datasets (`SYNTHETIC_HISTORY`)
— together with the machine's monotonic `cycle_number`, timing mode (`REALTIME` vs `DEMO`),
weather context, and exact `Decimal128` utility/revenue metrics for owner forecasting.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any

from bson import ObjectId
from pymongo.asynchronous.database import AsyncDatabase

from app.db import CYCLE_LOGS_COLLECTION
from app.schemas import (
    CycleSource,
    CycleTimingMode,
    MachineCycleLogOut,
    MachineType,
    PaymentMethod,
    TariffApplied,
    WaterTemperature,
    WeatherCondition,
)
from app.services.settings_service import BANGKOK_TZ
from app.utils.serializers import (
    ensure_utc,
    prepare_mongo_doc,
    quantize_money,
    quantize_unit,
    serialize_mongo_doc,
)


def build_cycle_log_doc(
    *,
    machine_id: ObjectId,
    machine_code: str,
    machine_type: MachineType | str,
    capacity_kg: int,
    cycle_number: int,
    source: CycleSource,
    timing_mode: CycleTimingMode,
    water_temp: WaterTemperature,
    weather_condition: WeatherCondition,
    started_at: datetime,
    completed_at: datetime,
    planned_duration_minutes: int,
    energy_kwh: Decimal,
    electricity_cost_thb: Decimal,
    water_cost_thb: Decimal,
    revenue_thb: Decimal,
    tariff_applied: TariffApplied,
    payment_method: PaymentMethod = PaymentMethod.COIN,
    amount_inserted_thb: Decimal | None = None,
    change_returned_thb: Decimal = Decimal("0.00"),
    booking_id: ObjectId | None = None,
) -> dict[str, Any]:
    """Construct a MongoDB document conforming to the `machine_cycle_logs` `$jsonSchema`."""
    start_utc = ensure_utc(started_at)
    end_utc = ensure_utc(completed_at)
    start_bkk = start_utc.astimezone(BANGKOK_TZ)

    m_type = machine_type.value if isinstance(machine_type, MachineType) else str(machine_type)
    actual_secs = max(0, int(round((end_utc - start_utc).total_seconds())))

    kwh_q = quantize_unit(energy_kwh)
    elec_q = quantize_money(electricity_cost_thb)
    water_q = quantize_money(water_cost_thb)
    total_util_q = quantize_money(elec_q + water_q)
    rev_q = quantize_money(revenue_thb)
    margin_q = quantize_money(rev_q - total_util_q)
    inserted_q = quantize_money(amount_inserted_thb if amount_inserted_thb is not None else rev_q)
    change_q = quantize_money(change_returned_thb)

    return {
        "machine_id": machine_id,
        "machine_code": machine_code,
        "machine_type": m_type,
        "capacity_kg": int(capacity_kg),
        "cycle_number": max(1, int(cycle_number)),
        "source": source.value,
        "timing_mode": timing_mode.value,
        "booking_id": booking_id,
        "water_temp": water_temp.value,
        "weather_condition": weather_condition.value,
        "is_weekend": start_bkk.weekday() >= 5,
        "started_at": start_utc,
        "completed_at": end_utc,
        "planned_duration_minutes": max(1, int(planned_duration_minutes)),
        "actual_duration_seconds": actual_secs,
        "energy_kwh": kwh_q,
        "electricity_cost_thb": elec_q,
        "water_cost_thb": water_q,
        "total_utility_cost_thb": total_util_q,
        "revenue_thb": rev_q,
        "gross_margin_thb": margin_q,
        "payment_method": payment_method.value,
        "amount_inserted_thb": inserted_q,
        "change_returned_thb": change_q,
        "tariff_applied": tariff_applied.value,
    }


async def record_machine_cycle_log(
    db: AsyncDatabase[dict[str, Any]],
    *,
    machine_doc: dict[str, Any],
    cycle_number: int,
    source: CycleSource,
    timing_mode: CycleTimingMode,
    water_temp: WaterTemperature,
    weather_condition: WeatherCondition,
    started_at: datetime,
    completed_at: datetime,
    planned_duration_minutes: int,
    energy_kwh: Decimal,
    electricity_cost_thb: Decimal,
    water_cost_thb: Decimal,
    revenue_thb: Decimal,
    tariff_applied: TariffApplied,
    payment_method: PaymentMethod = PaymentMethod.COIN,
    amount_inserted_thb: Decimal | None = None,
    change_returned_thb: Decimal = Decimal("0.00"),
    booking_id: ObjectId | None = None,
) -> MachineCycleLogOut:
    """Persist an immutable cycle usage record in `machine_cycle_logs`."""
    doc = build_cycle_log_doc(
        machine_id=machine_doc["_id"],
        machine_code=str(machine_doc["code"]),
        machine_type=str(machine_doc["machine_type"]),
        capacity_kg=int(machine_doc["capacity_kg"]),
        cycle_number=cycle_number,
        source=source,
        timing_mode=timing_mode,
        water_temp=water_temp,
        weather_condition=weather_condition,
        started_at=started_at,
        completed_at=completed_at,
        planned_duration_minutes=planned_duration_minutes,
        energy_kwh=energy_kwh,
        electricity_cost_thb=electricity_cost_thb,
        water_cost_thb=water_cost_thb,
        revenue_thb=revenue_thb,
        tariff_applied=tariff_applied,
        payment_method=payment_method,
        amount_inserted_thb=amount_inserted_thb,
        change_returned_thb=change_returned_thb,
        booking_id=booking_id,
    )
    res = await db[CYCLE_LOGS_COLLECTION].insert_one(prepare_mongo_doc(doc))
    doc["_id"] = res.inserted_id
    return MachineCycleLogOut.model_validate(serialize_mongo_doc(doc))
