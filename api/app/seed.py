"""Idempotent initial database seed skeleton.

Inserts starter machines, virtual holding slots, and one minimal sample booking
(only when the bookings collection is empty) using Decimal128 for all money/cost fields.

Can be executed automatically during app lifespan (`AUTO_SEED_ON_STARTUP=true`)
or manually via: `python -m app.seed`
"""

from __future__ import annotations

import asyncio
import logging
from decimal import Decimal
from typing import Any

from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from app.config import get_settings
from app.db import DatabaseManager
from app.schemas import (
    BookingStatus,
    HoldingSlotType,
    MachineStatus,
    MachineType,
    WaterTemperature,
)
from app.services.holding_service import build_holding_slot_doc
from app.utils.serializers import prepare_mongo_doc, utc_now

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
                "overtime_per_min_thb": Decimal("2.00"),
            },
            "energy_profile": {
                "rated_kwh_per_cycle": Decimal("0.7500"),
                "water_liters_per_cycle": Decimal("48.0000"),
                "electricity_cost_per_kwh_thb": Decimal("4.5000"),
            },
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
                "overtime_per_min_thb": Decimal("2.50"),
            },
            "energy_profile": {
                "rated_kwh_per_cycle": Decimal("0.9500"),
                "water_liters_per_cycle": Decimal("62.0000"),
                "electricity_cost_per_kwh_thb": Decimal("4.5000"),
            },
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
                "overtime_per_min_thb": Decimal("3.00"),
            },
            "energy_profile": {
                "rated_kwh_per_cycle": Decimal("1.3000"),
                "water_liters_per_cycle": Decimal("82.0000"),
                "electricity_cost_per_kwh_thb": Decimal("4.5000"),
            },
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
                "overtime_per_min_thb": Decimal("2.00"),
            },
            "energy_profile": {
                "rated_kwh_per_cycle": Decimal("2.1000"),
                "water_liters_per_cycle": Decimal("0.0000"),
                "electricity_cost_per_kwh_thb": Decimal("4.5000"),
            },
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
    """Idempotently populate starter documents for machines, holding_slots, and 1 sample booking."""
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

    # Seed one minimal completed booking only if the collection is completely empty
    existing_bookings = await db.bookings.count_documents({})
    if existing_bookings == 0:
        first_machine = await db.machines.find_one({"code": "W-10A"})
        if first_machine is not None:
            now = utc_now()
            sample_booking = {
                "booking_code": "BK-SEED-0001",
                "machine_id": first_machine["_id"],
                "machine_code": first_machine["code"],
                "customer_alias": "Demo Customer #1",
                "water_temp": WaterTemperature.WARM.value,
                "status": BookingStatus.COMPLETED.value,
                "pricing_snapshot": {
                    "base_price_thb": Decimal("40.00"),
                    "temp_surcharge_thb": Decimal("10.00"),
                    "overtime_fee_thb": Decimal("0.00"),
                    "estimated_energy_cost_thb": Decimal("3.38"),
                    "total_thb": Decimal("50.00"),
                },
                "holding_slot_code": None,
                "hold_expires_at": None,
                "created_at": now,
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
