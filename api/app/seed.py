"""Idempotent initial database seed + deterministic synthetic historical demo data generator.

- `seed_initial_data`: populates starter `store_settings`, 4 commercial machines with Thai
  temperature/water energy profiles, polymorphic holding slots (`H-01`..`H-03` BASKET,
  `L-01`..`L-02` LOCKER), and 1 starter booking.
- `seed_historical_demo_data`: generates 7-60 days of realistic synthetic bookings &
  Time-Series telemetry (`BK-HIST-...`) so `/owner` Aggregation Pipelines and Baseline
  Statistical Forecasts can be demonstrated immediately.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
from decimal import Decimal
import logging
import random
from typing import Any

from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from app.config import get_settings
from app.db import DatabaseManager, TELEMETRY_COLLECTION
from app.schemas import (
    BookingStatus,
    CostSource,
    HistoricalSeedResponse,
    HoldingSlotType,
    MachineEnergyProfile,
    MachinePricing,
    MachineStatus,
    MachineType,
    TelemetryEventType,
    WaterTemperature,
)
from app.services.holding_service import build_holding_slot_doc
from app.services.pricing_service import (
    calculate_initial_pricing_snapshot,
    calculate_water_cost_thb,
    expected_kwh_for_temperature,
)
from app.services.settings_service import (
    BANGKOK_TZ,
    get_store_settings,
    resolve_electricity_rate,
)
from app.utils.serializers import (
    prepare_mongo_doc,
    quantize_money,
    quantize_unit,
    serialize_mongo_doc,
    utc_now,
)

logger = logging.getLogger(__name__)


def _starter_machines() -> list[dict[str, Any]]:
    now = utc_now()
    return [
        {
            "code": "W-10A",
            "label": "Washer #1 (10 kg Standard)",
            "machine_type": MachineType.WASHER.value,
            "capacity_kg": 10,
            "status": MachineStatus.AVAILABLE.value,
            "supported_temps": [
                WaterTemperature.COLD.value,
                WaterTemperature.WARM.value,
                WaterTemperature.HOT.value,
            ],
            "pricing": {
                "base_price_thb": Decimal("40.00"),
                "warm_surcharge_thb": Decimal("10.00"),
                "hot_surcharge_thb": Decimal("20.00"),
            },
            "energy_profile": {
                "cold_kwh_per_cycle": Decimal("0.2200"),
                "warm_kwh_per_cycle": Decimal("0.7500"),
                "hot_kwh_per_cycle": Decimal("1.4000"),
                "water_liters_per_cycle": Decimal("75.0000"),
            },
            "cycle_count": 42,
            "maintenance_threshold_cycles": 200,
            "current_booking_id": None,
            "updated_at": now,
        },
        {
            "code": "W-14A",
            "label": "Washer #2 (14 kg Medium)",
            "machine_type": MachineType.WASHER.value,
            "capacity_kg": 14,
            "status": MachineStatus.AVAILABLE.value,
            "supported_temps": [
                WaterTemperature.COLD.value,
                WaterTemperature.WARM.value,
                WaterTemperature.HOT.value,
            ],
            "pricing": {
                "base_price_thb": Decimal("50.00"),
                "warm_surcharge_thb": Decimal("10.00"),
                "hot_surcharge_thb": Decimal("20.00"),
            },
            "energy_profile": {
                "cold_kwh_per_cycle": Decimal("0.2800"),
                "warm_kwh_per_cycle": Decimal("0.9000"),
                "hot_kwh_per_cycle": Decimal("1.6500"),
                "water_liters_per_cycle": Decimal("105.0000"),
            },
            "cycle_count": 28,
            "maintenance_threshold_cycles": 200,
            "current_booking_id": None,
            "updated_at": now,
        },
        {
            "code": "W-18A",
            "label": "Washer #3 (18 kg Jumbo Duvet)",
            "machine_type": MachineType.WASHER.value,
            "capacity_kg": 18,
            "status": MachineStatus.AVAILABLE.value,
            "supported_temps": [
                WaterTemperature.COLD.value,
                WaterTemperature.WARM.value,
                WaterTemperature.HOT.value,
            ],
            "pricing": {
                "base_price_thb": Decimal("70.00"),
                "warm_surcharge_thb": Decimal("15.00"),
                "hot_surcharge_thb": Decimal("25.00"),
            },
            "energy_profile": {
                "cold_kwh_per_cycle": Decimal("0.3500"),
                "warm_kwh_per_cycle": Decimal("1.1000"),
                "hot_kwh_per_cycle": Decimal("1.9500"),
                "water_liters_per_cycle": Decimal("140.0000"),
            },
            "cycle_count": 15,
            "maintenance_threshold_cycles": 200,
            "current_booking_id": None,
            "updated_at": now,
        },
        {
            "code": "D-18A",
            "label": "Dryer #1 (18 kg High-Flow)",
            "machine_type": MachineType.DRYER.value,
            "capacity_kg": 18,
            "status": MachineStatus.AVAILABLE.value,
            "supported_temps": [
                WaterTemperature.WARM.value,
                WaterTemperature.HOT.value,
            ],
            "pricing": {
                "base_price_thb": Decimal("50.00"),
                "warm_surcharge_thb": Decimal("0.00"),
                "hot_surcharge_thb": Decimal("10.00"),
            },
            "energy_profile": {
                "cold_kwh_per_cycle": Decimal("0.0000"),
                "warm_kwh_per_cycle": Decimal("1.8000"),
                "hot_kwh_per_cycle": Decimal("2.5000"),
                "water_liters_per_cycle": Decimal("0.0000"),
            },
            "cycle_count": 34,
            "maintenance_threshold_cycles": 250,
            "current_booking_id": None,
            "updated_at": now,
        },
    ]


def _starter_holding_slots() -> list[dict[str, Any]]:
    now = utc_now()
    baskets = [
        build_holding_slot_doc(
            slot_code=f"H-{idx:02d}",
            zone="Front Basket Rack",
            slot_type=HoldingSlotType.BASKET,
            now=now,
        )
        for idx in range(1, 4)
    ]
    lockers = [
        build_holding_slot_doc(
            slot_code=f"L-{idx:02d}",
            zone="Smart Locker Wall",
            slot_type=HoldingSlotType.LOCKER,
            now=now,
        )
        for idx in range(1, 3)
    ]
    return baskets + lockers


async def seed_initial_data(db: AsyncDatabase[dict[str, Any]]) -> dict[str, int]:
    """Idempotently populate starter store_settings, machines, holding_slots, and 1 sample booking."""
    store_settings = await get_store_settings(db)

    inserted_machines = 0
    inserted_slots = 0
    inserted_bookings = 0

    for machine in _starter_machines():
        res = await db.machines.update_one(
            {"code": machine["code"]},
            {"$setOnInsert": prepare_mongo_doc(machine)},
            upsert=True,
        )
        if res.upserted_id is not None:
            inserted_machines += 1

    for slot in _starter_holding_slots():
        res = await db.holding_slots.update_one(
            {"slot_code": slot["slot_code"]},
            {"$setOnInsert": prepare_mongo_doc(slot)},
            upsert=True,
        )
        if res.upserted_id is not None:
            inserted_slots += 1

    existing_bookings = await db.bookings.count_documents({})
    if existing_bookings == 0:
        first_machine = await db.machines.find_one({"code": "W-10A"})
        if first_machine is not None:
            now = utc_now()
            ser_m = serialize_mongo_doc(first_machine)
            pricing = MachinePricing.model_validate(ser_m["pricing"])
            energy_profile = MachineEnergyProfile.model_validate(ser_m["energy_profile"])
            snapshot = calculate_initial_pricing_snapshot(
                pricing,
                energy_profile,
                WaterTemperature.WARM,
                store_settings=store_settings,
                at_utc=now,
            )
            rate_kwh, tariff_applied = resolve_electricity_rate(store_settings, now)
            water_cost = calculate_water_cost_thb(
                energy_profile.water_liters_per_cycle,
                store_settings.water_rate_per_m3_thb,
            )
            actual_kwh = energy_profile.warm_kwh_per_cycle
            actual_elec = quantize_money(actual_kwh * rate_kwh)
            total_util = quantize_money(actual_elec + water_cost)

            sample_booking = {
                "booking_code": "BK-SEED-0001",
                "machine_id": first_machine["_id"],
                "machine_code": first_machine["code"],
                "customer_alias": "Demo Customer #1",
                "water_temp": WaterTemperature.WARM.value,
                "status": BookingStatus.COMPLETED.value,
                "pricing_snapshot": snapshot.model_dump(),
                "actual_cost": {
                    "actual_kwh": actual_kwh,
                    "actual_electricity_cost_thb": actual_elec,
                    "water_cost_thb": water_cost,
                    "total_utility_cost_thb": total_util,
                    "gross_margin_thb": quantize_money(snapshot.total_thb - total_util),
                    "tariff_applied": tariff_applied.value,
                    "cost_source": CostSource.ESTIMATED.value,
                },
                "holding_slot_code": None,
                "hold_expires_at": None,
                "started_at": now - timedelta(minutes=35),
                "wash_completed_at": now - timedelta(minutes=5),
                "holding_moved_at": None,
                "picked_up_at": now,
                "created_at": now - timedelta(minutes=40),
                "updated_at": now,
            }
            res = await db.bookings.update_one(
                {"booking_code": sample_booking["booking_code"]},
                {"$setOnInsert": prepare_mongo_doc(sample_booking)},
                upsert=True,
            )
            if res.upserted_id is not None:
                inserted_bookings += 1

    logger.info(
        "Seed summary: +%d machines, +%d holding slots, +%d sample bookings.",
        inserted_machines,
        inserted_slots,
        inserted_bookings,
    )
    return {
        "machines": inserted_machines,
        "holding_slots": inserted_slots,
        "bookings": inserted_bookings,
    }


async def seed_historical_demo_data(
    db: AsyncDatabase[dict[str, Any]],
    *,
    days: int = 21,
    clear_existing_demo: bool = False,
) -> HistoricalSeedResponse:
    """Populate deterministic synthetic historical bookings & telemetry for analytics/forecast demos."""
    await seed_initial_data(db)
    store_settings = await get_store_settings(db)

    if clear_existing_demo:
        await db.bookings.delete_many({"booking_code": {"$regex": r"^BK-HIST-"}})
    else:
        existing_hist = await db.bookings.count_documents({"booking_code": {"$regex": r"^BK-HIST-"}})
        if existing_hist > 0:
            return HistoricalSeedResponse(
                days_generated=days,
                bookings_inserted=0,
                telemetry_inserted=0,
                skipped_existing=True,
            )

    machines = await db.machines.find({}).to_list(length=50)
    if not machines:
        return HistoricalSeedResponse(
            days_generated=days,
            bookings_inserted=0,
            telemetry_inserted=0,
            skipped_existing=False,
        )

    rng = random.Random(42)
    now_utc = utc_now()
    now_bkk = now_utc.astimezone(BANGKOK_TZ)

    # Weighted Thai laundromat hourly distribution (peaks at 10-12 and 18-21)
    hour_choices = [8, 9, 10, 11, 13, 15, 17, 18, 19, 20, 21, 22]
    hour_weights = [3, 4, 8, 7, 4, 5, 8, 12, 14, 13, 9, 4]
    customer_names = [
        "คุณมิ้นท์", "คุณบีม", "คุณนนท์", "คุณพลอย", "คุณก้อง", "คุณแพร",
        "คุณต้น", "คุณฝ้าย", "คุณเจ", "คุณมายด์", "คุณโอ๊ต", "คุณไอซ์",
    ]
    holding_codes = ["H-01", "H-02", "H-03", "L-01", "L-02"]

    bookings_batch: list[dict[str, Any]] = []
    telemetry_batch: list[dict[str, Any]] = []
    seq = 1

    for days_ago in range(days, 0, -1):
        day_local = (now_bkk - timedelta(days=days_ago)).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        # Weekend evenings & slight upward trend across recent weeks
        is_weekend = day_local.weekday() >= 5
        trend_bump = 1 if days_ago <= 7 else 0
        daily_count = (rng.randint(8, 12) if is_weekend else rng.randint(5, 8)) + trend_bump

        for _ in range(daily_count):
            machine = rng.choice(machines)
            ser_m = serialize_mongo_doc(machine)
            pricing = MachinePricing.model_validate(ser_m["pricing"])
            energy_profile = MachineEnergyProfile.model_validate(ser_m["energy_profile"])
            supported = [WaterTemperature(t) for t in machine["supported_temps"]]

            if len(supported) == 3:
                water_temp = rng.choices(supported, weights=[45, 35, 20], k=1)[0]
            else:
                water_temp = rng.choices(supported, weights=[55, 45], k=1)[0]

            hour = rng.choices(hour_choices, weights=hour_weights, k=1)[0]
            minute = rng.randint(0, 55)
            created_local = day_local.replace(hour=hour, minute=minute)
            created_utc = created_local.astimezone(now_utc.tzinfo)
            started_utc = created_utc + timedelta(minutes=3)
            wash_completed_utc = started_utc + timedelta(minutes=30)

            moved_to_holding = rng.random() < 0.24
            if moved_to_holding:
                holding_moved_utc = wash_completed_utc + timedelta(minutes=16)
                picked_up_utc = holding_moved_utc + timedelta(minutes=rng.randint(10, 45))
                slot_code = rng.choice(holding_codes)
            else:
                holding_moved_utc = None
                picked_up_utc = wash_completed_utc + timedelta(minutes=rng.randint(2, 12))
                slot_code = None

            snapshot = calculate_initial_pricing_snapshot(
                pricing,
                energy_profile,
                water_temp,
                store_settings=store_settings,
                at_utc=started_utc,
            )
            rate_kwh, tariff_applied = resolve_electricity_rate(store_settings, started_utc)
            base_kwh = expected_kwh_for_temperature(energy_profile, water_temp)
            jitter = Decimal(str(round(rng.uniform(0.92, 1.09), 2)))
            actual_kwh = quantize_unit(base_kwh * jitter)
            actual_elec = quantize_money(actual_kwh * rate_kwh)
            water_cost = calculate_water_cost_thb(
                energy_profile.water_liters_per_cycle,
                store_settings.water_rate_per_m3_thb,
            )
            total_util = quantize_money(actual_elec + water_cost)

            booking_doc = {
                "booking_code": f"BK-HIST-{day_local.strftime('%Y%m%d')}-{seq:04d}",
                "machine_id": machine["_id"],
                "machine_code": machine["code"],
                "customer_alias": rng.choice(customer_names),
                "water_temp": water_temp.value,
                "status": BookingStatus.COMPLETED.value,
                "pricing_snapshot": snapshot.model_dump(),
                "actual_cost": {
                    "actual_kwh": actual_kwh,
                    "actual_electricity_cost_thb": actual_elec,
                    "water_cost_thb": water_cost,
                    "total_utility_cost_thb": total_util,
                    "gross_margin_thb": quantize_money(snapshot.total_thb - total_util),
                    "tariff_applied": tariff_applied.value,
                    "cost_source": CostSource.TELEMETRY.value,
                },
                "holding_slot_code": slot_code,
                "hold_expires_at": None,
                "started_at": started_utc,
                "wash_completed_at": wash_completed_utc,
                "holding_moved_at": holding_moved_utc,
                "picked_up_at": picked_up_utc,
                "created_at": created_utc,
                "updated_at": picked_up_utc,
            }
            bookings_batch.append(prepare_mongo_doc(booking_doc))

            # Store a summary Time-Series telemetry point for the cycle
            avg_watts = quantize_unit(actual_kwh * Decimal("2000"))
            temp_c = (
                Decimal("60.0000")
                if water_temp == WaterTemperature.HOT
                else Decimal("40.0000")
                if water_temp == WaterTemperature.WARM
                else Decimal("27.0000")
            )
            telemetry_batch.append(
                prepare_mongo_doc(
                    {
                        "timestamp": wash_completed_utc,
                        "meta": {
                            "machine_id": machine["_id"],
                            "machine_code": machine["code"],
                            "machine_type": machine["machine_type"],
                        },
                        "event_type": TelemetryEventType.CYCLE_COMPLETED.value,
                        "power_watts": avg_watts,
                        "water_temp_c": temp_c,
                        "drum_rpm": 0,
                        "remaining_seconds": 0,
                        "duration_seconds": 1800,
                        "energy_kwh_delta": actual_kwh,
                        "estimated_cost_delta_thb": actual_elec,
                    }
                )
            )
            seq += 1

    if bookings_batch:
        await db.bookings.insert_many(bookings_batch)
    if telemetry_batch:
        await db[TELEMETRY_COLLECTION].insert_many(telemetry_batch)

    logger.info(
        "Seeded %d historical bookings and %d telemetry points across %d days.",
        len(bookings_batch),
        len(telemetry_batch),
        days,
    )
    return HistoricalSeedResponse(
        days_generated=days,
        bookings_inserted=len(bookings_batch),
        telemetry_inserted=len(telemetry_batch),
        skipped_existing=False,
    )


async def _run_cli_seed() -> None:
    logging.basicConfig(level=logging.INFO)
    settings = get_settings()
    manager = DatabaseManager(settings)
    await manager.connect()
    try:
        if manager.db is None:
            raise RuntimeError("MongoDB database handle is unavailable.")
        await seed_initial_data(manager.db)
    except PyMongoError as exc:
        logger.error("Failed to seed MongoDB: %s", exc)
        raise
    finally:
        await manager.close()


if __name__ == "__main__":
    asyncio.run(_run_cli_seed())
