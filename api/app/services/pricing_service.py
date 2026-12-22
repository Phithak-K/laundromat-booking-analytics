"""Decimal-safe 2-tier pricing & Thai laundromat utility cost service.

Tier 1 (`PricingSnapshot` at booking time):
  - Price = `base_price_thb + temp_surcharge_thb` (zero overtime penalty fees)
  - Estimated Electricity = `temp_kwh_per_cycle * active_rate_per_kwh` (FLAT or TOU)
  - Estimated Water = `(water_liters_per_cycle / 1000) * water_rate_per_m3`

Tier 2 (`ActualCostSnapshot` at `WASH_COMPLETED`):
  - Aggregates real `machine_telemetry` Time-Series kWh & electricity cost within
    `[started_at, finished_at]`, falling back to Tier-1 estimated electricity if no
    telemetry was emitted for that cycle.
  - Adds water cost from `machines.energy_profile.water_liters_per_cycle`.
  - Computes `gross_margin_thb = total_thb - total_utility_cost_thb`.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any

from pymongo.asynchronous.database import AsyncDatabase

from app.db import TELEMETRY_COLLECTION
from app.schemas import (
    ActualCostSnapshot,
    CostSource,
    MachineEnergyProfile,
    MachinePricing,
    PricingSnapshot,
    StoreSettingsOut,
    WaterTemperature,
)
from app.services.settings_service import default_store_settings_doc, resolve_electricity_rate
from app.utils.serializers import (
    decimal128_to_decimal,
    ensure_utc,
    quantize_money,
    quantize_unit,
    serialize_mongo_doc,
    utc_now,
)

LITERS_PER_M3 = Decimal("1000")
WATTS_PER_KW = Decimal("1000")
SECONDS_PER_HOUR = Decimal("3600")


def _default_settings_out() -> StoreSettingsOut:
    return StoreSettingsOut.model_validate(serialize_mongo_doc(default_store_settings_doc()))


def expected_kwh_for_temperature(
    energy_profile: MachineEnergyProfile,
    water_temp: WaterTemperature,
) -> Decimal:
    """Select expected kWh per cycle based on chosen water/heat temperature."""
    if water_temp == WaterTemperature.HOT:
        return energy_profile.hot_kwh_per_cycle
    if water_temp == WaterTemperature.WARM:
        return energy_profile.warm_kwh_per_cycle
    return energy_profile.cold_kwh_per_cycle


def calculate_water_cost_thb(
    water_liters: Decimal,
    water_rate_per_m3_thb: Decimal,
) -> Decimal:
    """Compute exact THB water cost: `(liters / 1000) * water_rate_per_m3`."""
    return quantize_money((water_liters / LITERS_PER_M3) * water_rate_per_m3_thb)


def calculate_telemetry_energy_and_cost(
    power_watts: Decimal,
    duration_seconds: int,
    rate_per_kwh_thb: Decimal,
) -> tuple[Decimal, Decimal]:
    """Compute exact `(delta_kwh, electricity_cost_thb)` from telemetry power and duration."""
    delta_kwh = quantize_unit(
        (power_watts / WATTS_PER_KW) * (Decimal(duration_seconds) / SECONDS_PER_HOUR)
    )
    cost_thb = quantize_money(delta_kwh * rate_per_kwh_thb)
    return delta_kwh, cost_thb


def calculate_initial_pricing_snapshot(
    pricing: MachinePricing,
    energy_profile: MachineEnergyProfile,
    water_temp: WaterTemperature,
    store_settings: StoreSettingsOut | None = None,
    at_utc: datetime | None = None,
) -> PricingSnapshot:
    """Compute Tier-1 immutable PricingSnapshot at booking time using exact Decimal math."""
    settings = store_settings or _default_settings_out()
    rate_per_kwh, _ = resolve_electricity_rate(settings, at_utc)

    if water_temp == WaterTemperature.WARM:
        temp_surcharge = pricing.warm_surcharge_thb
    elif water_temp == WaterTemperature.HOT:
        temp_surcharge = pricing.hot_surcharge_thb
    else:
        temp_surcharge = Decimal("0.00")

    expected_kwh = expected_kwh_for_temperature(energy_profile, water_temp)
    est_elec_cost = quantize_money(expected_kwh * rate_per_kwh)
    est_water_cost = calculate_water_cost_thb(
        energy_profile.water_liters_per_cycle,
        settings.water_rate_per_m3_thb,
    )
    est_total_utility = quantize_money(est_elec_cost + est_water_cost)
    total_thb = quantize_money(pricing.base_price_thb + temp_surcharge)

    return PricingSnapshot(
        base_price_thb=quantize_money(pricing.base_price_thb),
        temp_surcharge_thb=quantize_money(temp_surcharge),
        estimated_electricity_cost_thb=est_elec_cost,
        estimated_water_cost_thb=est_water_cost,
        estimated_energy_cost_thb=est_total_utility,
        total_thb=total_thb,
    )


async def reconcile_actual_cost(
    db: AsyncDatabase[dict[str, Any]],
    booking_doc: dict[str, Any],
    machine_doc: dict[str, Any],
    store_settings: StoreSettingsOut,
    *,
    finished_at: datetime | None = None,
) -> ActualCostSnapshot:
    """Compute Tier-2 ActualCostSnapshot on `WASH_COMPLETED` by aggregating `machine_telemetry`."""
    end_ts = ensure_utc(finished_at or utc_now())
    start_raw = booking_doc.get("started_at") or booking_doc.get("created_at") or end_ts
    start_ts = ensure_utc(start_raw)

    serialized_machine = serialize_mongo_doc(machine_doc)
    energy_profile = MachineEnergyProfile.model_validate(serialized_machine["energy_profile"])
    water_temp = WaterTemperature(booking_doc["water_temp"])
    rate_per_kwh, tariff_applied = resolve_electricity_rate(store_settings, start_ts)

    water_cost = calculate_water_cost_thb(
        energy_profile.water_liters_per_cycle,
        store_settings.water_rate_per_m3_thb,
    )

    # Aggregate actual Time-Series telemetry emitted during this booking's wash window
    agg_cursor = await db[TELEMETRY_COLLECTION].aggregate(
        [
            {
                "$match": {
                    "meta.machine_id": booking_doc["machine_id"],
                    "timestamp": {"$gte": start_ts, "$lte": end_ts},
                }
            },
            {
                "$group": {
                    "_id": None,
                    "points": {"$sum": 1},
                    "total_kwh": {"$sum": "$energy_kwh_delta"},
                    "total_elec_cost": {"$sum": "$estimated_cost_delta_thb"},
                }
            },
        ]
    )
    rows = await agg_cursor.to_list(length=1)

    if rows and int(rows[0].get("points", 0)) > 0:
        actual_kwh = quantize_unit(decimal128_to_decimal(rows[0].get("total_kwh", Decimal("0.0000"))))
        actual_elec_cost = quantize_money(
            decimal128_to_decimal(rows[0].get("total_elec_cost", Decimal("0.00")))
        )
        cost_source = CostSource.TELEMETRY
    else:
        actual_kwh = quantize_unit(expected_kwh_for_temperature(energy_profile, water_temp))
        actual_elec_cost = quantize_money(actual_kwh * rate_per_kwh)
        cost_source = CostSource.ESTIMATED

    total_utility = quantize_money(actual_elec_cost + water_cost)
    total_revenue = quantize_money(
        decimal128_to_decimal(booking_doc["pricing_snapshot"]["total_thb"])
    )
    gross_margin = quantize_money(total_revenue - total_utility)

    return ActualCostSnapshot(
        actual_kwh=actual_kwh,
        actual_electricity_cost_thb=actual_elec_cost,
        water_cost_thb=water_cost,
        total_utility_cost_thb=total_utility,
        gross_margin_thb=gross_margin,
        tariff_applied=tariff_applied,
        cost_source=cost_source,
    )
