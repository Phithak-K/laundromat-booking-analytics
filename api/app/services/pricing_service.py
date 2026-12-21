"""Decimal-safe pricing service for drum capacity, water temperature, and overtime fees.

All financial arithmetic strictly uses `decimal.Decimal` — zero binary floats.
"""

from __future__ import annotations

from decimal import Decimal

from app.schemas import (
    MachineEnergyProfile,
    MachinePricing,
    PricingSnapshot,
    WaterTemperature,
)
from app.utils.serializers import quantize_money


def calculate_initial_pricing_snapshot(
    pricing: MachinePricing,
    energy_profile: MachineEnergyProfile,
    water_temp: WaterTemperature,
) -> PricingSnapshot:
    """Compute an immutable initial PricingSnapshot using exact Decimal math.

    TODO(pricing-v2):
      - Apply dynamic peak-hour pricing tiers and loyalty promo adjustments.
      - Multiply `rated_kwh_per_cycle` by temperature-specific heating factors
        (e.g., WARM x1.35, HOT x1.85) plus municipal water cost per liter.
    """
    if water_temp == WaterTemperature.WARM:
        temp_surcharge = pricing.warm_surcharge_thb
    elif water_temp == WaterTemperature.HOT:
        temp_surcharge = pricing.hot_surcharge_thb
    else:
        temp_surcharge = Decimal("0.00")

    estimated_energy_cost = quantize_money(
        energy_profile.rated_kwh_per_cycle * energy_profile.electricity_cost_per_kwh_thb
    )
    overtime_fee = Decimal("0.00")
    total_thb = quantize_money(pricing.base_price_thb + temp_surcharge + overtime_fee)

    return PricingSnapshot(
        base_price_thb=quantize_money(pricing.base_price_thb),
        temp_surcharge_thb=quantize_money(temp_surcharge),
        overtime_fee_thb=overtime_fee,
        estimated_energy_cost_thb=estimated_energy_cost,
        total_thb=total_thb,
    )


def calculate_overtime_fee(
    overtime_minutes: int,
    overtime_per_min_thb: Decimal,
    grace_period_minutes: int = 10,
) -> Decimal:
    """Placeholder overtime penalty calculator.

    TODO(pricing-overtime):
      - Implement grace period countdown, progressive penalty caps, and fee waiver
        rules when an attendant moves finished laundry into a Holding Slot.
    """
    billable_minutes = max(0, overtime_minutes - grace_period_minutes)
    return quantize_money(Decimal(billable_minutes) * overtime_per_min_thb)
