"""Virtual IoT telemetry simulator service writing to MongoDB Time-Series collection.

Supports:
  - Single-event emission (`emit_telemetry`) computing exact Decimal kWh & THB cost from
    active `store_settings` (`FLAT` or `TOU`) and broadcasting via WebSocket Hub.
  - Compressed Auto-Cycle playback (`run_demo_auto_cycle`) simulating a complete 30-minute
    wash/dry cycle in ~7-10 seconds with realistic heating & spin power curves, writing
    real Time-Series records and reconciling Tier-2 `actual_cost` on completion.
"""

from __future__ import annotations

import asyncio
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase
import redis.asyncio as aioredis

from app.db import TELEMETRY_COLLECTION
from app.schemas import (
    AutoCycleRequest,
    AutoCycleResponse,
    BookingStatus,
    BookingTransitionRequest,
    MachineStatus,
    MachineType,
    TelemetryEmitRequest,
    TelemetryEventType,
    TelemetryRecordOut,
    WaterTemperature,
)
from app.services import booking_service, settings_service
from app.services.pricing_service import calculate_telemetry_energy_and_cost
from app.services.ws_manager import WebSocketManager
from app.utils.serializers import (
    object_id_to_str,
    prepare_mongo_doc,
    quantize_money,
    quantize_unit,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

# Each simulated step represents 5 real minutes (300s) -> 6 steps = 30-minute cycle
_STEP_REAL_DURATION_SECONDS = 300


def _build_cycle_profile(
    machine_type: MachineType,
    water_temp: WaterTemperature,
) -> list[tuple[TelemetryEventType, Decimal, Decimal, int, int]]:
    """Return 6-step (event_type, power_watts, water_temp_c, drum_rpm, remaining_seconds)."""
    if machine_type == MachineType.DRYER:
        heat_w = Decimal("4800.0000") if water_temp == WaterTemperature.HOT else Decimal("3600.0000")
        temp_c = Decimal("68.0000") if water_temp == WaterTemperature.HOT else Decimal("52.0000")
        return [
            (TelemetryEventType.CYCLE_STARTED, heat_w, temp_c, 55, 1500),
            (TelemetryEventType.HEARTBEAT, heat_w, temp_c, 55, 1200),
            (TelemetryEventType.HEARTBEAT, heat_w, temp_c, 55, 900),
            (TelemetryEventType.HEARTBEAT, heat_w, temp_c, 55, 600),
            (TelemetryEventType.SPIN_PHASE, Decimal("1800.0000"), Decimal("42.0000"), 50, 300),
            (TelemetryEventType.CYCLE_COMPLETED, Decimal("120.0000"), Decimal("35.0000"), 0, 0),
        ]

    if water_temp == WaterTemperature.HOT:
        return [
            (TelemetryEventType.CYCLE_STARTED, Decimal("4200.0000"), Decimal("48.0000"), 50, 1500),
            (TelemetryEventType.HEARTBEAT, Decimal("4600.0000"), Decimal("60.0000"), 55, 1200),
            (TelemetryEventType.HEARTBEAT, Decimal("3200.0000"), Decimal("58.0000"), 60, 900),
            (TelemetryEventType.SPIN_PHASE, Decimal("1400.0000"), Decimal("38.0000"), 900, 600),
            (TelemetryEventType.SPIN_PHASE, Decimal("1200.0000"), Decimal("30.0000"), 1150, 300),
            (TelemetryEventType.CYCLE_COMPLETED, Decimal("80.0000"), Decimal("28.0000"), 0, 0),
        ]

    if water_temp == WaterTemperature.WARM:
        return [
            (TelemetryEventType.CYCLE_STARTED, Decimal("2400.0000"), Decimal("36.0000"), 50, 1500),
            (TelemetryEventType.HEARTBEAT, Decimal("2600.0000"), Decimal("42.0000"), 55, 1200),
            (TelemetryEventType.HEARTBEAT, Decimal("1200.0000"), Decimal("40.0000"), 60, 900),
            (TelemetryEventType.SPIN_PHASE, Decimal("1100.0000"), Decimal("32.0000"), 900, 600),
            (TelemetryEventType.SPIN_PHASE, Decimal("1000.0000"), Decimal("29.0000"), 1100, 300),
            (TelemetryEventType.CYCLE_COMPLETED, Decimal("60.0000"), Decimal("28.0000"), 0, 0),
        ]

    # COLD wash: motor + pump only, no heating element
    return [
        (TelemetryEventType.CYCLE_STARTED, Decimal("420.0000"), Decimal("27.0000"), 50, 1500),
        (TelemetryEventType.HEARTBEAT, Decimal("500.0000"), Decimal("27.0000"), 55, 1200),
        (TelemetryEventType.HEARTBEAT, Decimal("480.0000"), Decimal("27.0000"), 60, 900),
        (TelemetryEventType.SPIN_PHASE, Decimal("750.0000"), Decimal("27.0000"), 900, 600),
        (TelemetryEventType.SPIN_PHASE, Decimal("850.0000"), Decimal("27.0000"), 1100, 300),
        (TelemetryEventType.CYCLE_COMPLETED, Decimal("50.0000"), Decimal("27.0000"), 0, 0),
    ]


async def emit_telemetry(
    db: AsyncDatabase[dict[str, Any]],
    ws_manager: WebSocketManager,
    payload: TelemetryEmitRequest,
) -> TelemetryRecordOut:
    """Insert a single simulated IoT telemetry event into `machine_telemetry` Time-Series collection."""
    machine_oid = str_to_object_id(payload.machine_id)
    machine_doc = await db.machines.find_one({"_id": machine_oid})
    if machine_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    now = utc_now()
    store_settings = await settings_service.get_store_settings(db)
    rate_per_kwh, _ = settings_service.resolve_electricity_rate(store_settings, now)
    energy_kwh_delta, computed_cost_delta = calculate_telemetry_energy_and_cost(
        payload.power_watts,
        payload.duration_seconds,
        rate_per_kwh,
    )
    cost_delta = (
        payload.estimated_cost_delta_thb
        if payload.estimated_cost_delta_thb is not None
        else computed_cost_delta
    )

    telemetry_doc: dict[str, Any] = {
        "timestamp": now,
        "meta": {
            "machine_id": machine_oid,
            "machine_code": machine_doc["code"],
            "machine_type": machine_doc["machine_type"],
        },
        "event_type": payload.event_type.value,
        "power_watts": payload.power_watts,
        "water_temp_c": payload.water_temp_c,
        "drum_rpm": payload.drum_rpm,
        "remaining_seconds": payload.remaining_seconds,
        "duration_seconds": payload.duration_seconds,
        "energy_kwh_delta": energy_kwh_delta,
        "estimated_cost_delta_thb": cost_delta,
    }

    await db[TELEMETRY_COLLECTION].insert_one(prepare_mongo_doc(telemetry_doc))

    if payload.target_machine_status is not None:
        await db.machines.update_one(
            {"_id": machine_oid},
            {
                "$set": {
                    "status": payload.target_machine_status.value,
                    "updated_at": now,
                }
            },
        )

    record = TelemetryRecordOut.model_validate(serialize_mongo_doc(telemetry_doc))
    await ws_manager.broadcast_json(
        {
            "type": "telemetry",
            "data": record.model_dump(mode="json"),
        }
    )
    return record


async def run_demo_auto_cycle(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    ws_manager: WebSocketManager,
    payload: AutoCycleRequest,
) -> AutoCycleResponse:
    """Simulate a full 6-step compressed wash/dry cycle, writing real Time-Series telemetry.

    If the machine has an active booking (or `payload.booking_id` is given), progresses that
    booking to `RUNNING` -> `WASH_COMPLETED` so Tier-2 `actual_cost` reconciles from the
    emitted telemetry and `cycle_count` increments atomically via `$inc`.
    """
    machine_oid = str_to_object_id(payload.machine_id)
    machine_doc = await db.machines.find_one({"_id": machine_oid})
    if machine_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    supported_temps = machine_doc.get("supported_temps", [])
    if payload.water_temp.value not in supported_temps:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Temperature {payload.water_temp.value} is not supported by {machine_doc['code']}.",
        )

    # Resolve optional linked booking
    linked_booking_id: str | None = payload.booking_id
    if linked_booking_id is None and machine_doc.get("current_booking_id") is not None:
        linked_booking_id = object_id_to_str(machine_doc["current_booking_id"])

    active_booking_doc: dict[str, Any] | None = None
    if linked_booking_id is not None:
        active_booking_doc = await db.bookings.find_one({"_id": str_to_object_id(linked_booking_id)})

    # Advance linked booking to RUNNING if it is RESERVED or CHECKED_IN
    if active_booking_doc is not None:
        b_status = BookingStatus(active_booking_doc["status"])
        if b_status == BookingStatus.RESERVED:
            await booking_service.transition_booking_status(
                db,
                redis_client,
                linked_booking_id or "",
                BookingTransitionRequest(target_status=BookingStatus.CHECKED_IN),
            )
            b_status = BookingStatus.CHECKED_IN
        if b_status == BookingStatus.CHECKED_IN:
            await booking_service.transition_booking_status(
                db,
                redis_client,
                linked_booking_id or "",
                BookingTransitionRequest(target_status=BookingStatus.RUNNING),
            )
    else:
        await db.machines.update_one(
            {"_id": machine_oid},
            {"$set": {"status": MachineStatus.RUNNING.value, "updated_at": utc_now()}},
        )

    store_settings = await settings_service.get_store_settings(db)
    _, tariff_applied = settings_service.resolve_electricity_rate(store_settings, utc_now())
    steps = _build_cycle_profile(MachineType(machine_doc["machine_type"]), payload.water_temp)

    total_kwh = Decimal("0.0000")
    total_elec_cost = Decimal("0.00")

    for idx, (evt_type, power_w, temp_c, rpm, rem_sec) in enumerate(steps):
        is_last = idx == len(steps) - 1
        rec = await emit_telemetry(
            db,
            ws_manager,
            TelemetryEmitRequest(
                machine_id=payload.machine_id,
                event_type=evt_type,
                power_watts=power_w,
                water_temp_c=temp_c,
                drum_rpm=rpm,
                remaining_seconds=rem_sec,
                duration_seconds=_STEP_REAL_DURATION_SECONDS,
                target_machine_status=MachineStatus.RUNNING if not is_last else None,
            ),
        )
        total_kwh += rec.energy_kwh_delta
        total_elec_cost += rec.estimated_cost_delta_thb

        if not is_last and payload.step_delay_ms > 0:
            await asyncio.sleep(payload.step_delay_ms / 1000.0)

    # Complete cycle (reconciles Tier-2 actual_cost from telemetry & increments cycle_count)
    updated_booking_id: str | None = None
    if active_booking_doc is not None and linked_booking_id is not None:
        fresh_booking = await db.bookings.find_one({"_id": str_to_object_id(linked_booking_id)})
        if fresh_booking is not None and fresh_booking.get("status") == BookingStatus.RUNNING.value:
            await booking_service.transition_booking_status(
                db,
                redis_client,
                linked_booking_id,
                BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED),
            )
            updated_booking_id = linked_booking_id
    else:
        await db.machines.update_one(
            {"_id": machine_oid},
            {
                "$set": {"status": MachineStatus.WASH_COMPLETED.value, "updated_at": utc_now()},
                "$inc": {"cycle_count": 1},
            },
        )

    return AutoCycleResponse(
        machine_id=payload.machine_id,
        machine_code=machine_doc["code"],
        water_temp=payload.water_temp,
        steps_emitted=len(steps),
        total_kwh=quantize_unit(total_kwh),
        total_electricity_cost_thb=quantize_money(total_elec_cost),
        tariff_applied=tariff_applied,
        final_machine_status=MachineStatus.WASH_COMPLETED,
        updated_booking_id=updated_booking_id,
    )


async def list_recent_telemetry(
    db: AsyncDatabase[dict[str, Any]],
    *,
    machine_id: str | None = None,
    limit: int = 20,
) -> list[TelemetryRecordOut]:
    """Fetch recent telemetry points from the MongoDB Time-Series collection."""
    query: dict[str, Any] = {}
    if machine_id is not None:
        query["meta.machine_id"] = str_to_object_id(machine_id)

    cursor = db[TELEMETRY_COLLECTION].find(query).sort("timestamp", DESCENDING).limit(limit)
    docs = await cursor.to_list(length=limit)
    return [TelemetryRecordOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]
