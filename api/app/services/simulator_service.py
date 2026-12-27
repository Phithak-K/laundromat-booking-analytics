"""Virtual IoT telemetry simulator service writing to MongoDB Time-Series collection.

Supports:
  - Single-event emission (`emit_telemetry`) computing exact Decimal kWh & THB cost from
    active `store_settings` (`FLAT` or `TOU`) and broadcasting via WebSocket Hub.
  - Compressed Auto-Cycle playback (`run_demo_auto_cycle`) simulating a complete 30-minute
    wash/dry cycle in ~7-10 seconds.
  - Concurrent Multi-Machine Runner (`SimulatorCycleManager`) supporting BOTH:
      * `DEMO` mode: fast compressed 6-step cycle (~10 seconds) for presentations.
      * `REALTIME` mode: wall-clock-synchronized timer (1–120 real minutes) with live
        `started_at`, `estimated_finish_at`, real elapsed telemetry intervals, and automatic
        cycle logging into `machine_cycle_logs` + atomic `$inc: { cycle_count: 1 }`.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from decimal import Decimal
import math
from typing import Any

from fastapi import HTTPException, status
from pymongo import DESCENDING, ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase
import redis.asyncio as aioredis

from app.db import TELEMETRY_COLLECTION
from app.schemas import (
    ActiveCycleInfo,
    AutoCycleRequest,
    AutoCycleResponse,
    BookingStatus,
    BookingTransitionRequest,
    CycleSource,
    CycleStartItem,
    CycleTimingMode,
    MachineEnergyProfile,
    MachineOut,
    MachinePricing,
    MachineStatus,
    MachineType,
    MachineUnloadResponse,
    MultiCycleStartRequest,
    MultiCycleStartResponse,
    MultiCycleStopRequest,
    MultiCycleStopResponse,
    PaymentMethod,
    TelemetryEmitRequest,
    TelemetryEventType,
    TelemetryRecordOut,
    WaterTemperature,
    WeatherCondition,
)
from app.services import booking_service, cycle_log_service, settings_service, weather_service
from app.services.pricing_service import (
    calculate_initial_pricing_snapshot,
    calculate_telemetry_energy_and_cost,
    calculate_water_cost_thb,
)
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

# Each compressed demo step represents 5 simulated minutes (300s) -> 6 steps = 30-minute cycle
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


def _profile_stage_for_progress(
    steps: list[tuple[TelemetryEventType, Decimal, Decimal, int, int]],
    progress: float,
) -> tuple[TelemetryEventType, Decimal, Decimal, int]:
    """Map normalized cycle progress [0.0, 1.0) onto the active non-terminal stage (indices 0..4)."""
    active_stages = steps[:5]
    idx = min(len(active_stages) - 1, max(0, int(progress * len(active_stages))))
    evt, watts, temp_c, rpm, _ = active_stages[idx]
    return evt, watts, temp_c, rpm


async def _complete_standalone_cycle_and_log(
    db: AsyncDatabase[dict[str, Any]],
    *,
    machine_oid: Any,
    water_temp: WaterTemperature,
    timing_mode: CycleTimingMode,
    weather_condition: WeatherCondition,
    started_at: datetime,
    completed_at: datetime,
    planned_duration_minutes: int,
    total_kwh: Decimal,
    total_elec_cost: Decimal,
    payment_method: PaymentMethod = PaymentMethod.COIN,
    amount_inserted_thb: Decimal | None = None,
    change_returned_thb: Decimal = Decimal("0.00"),
) -> None:
    """Set standalone machine to WASH_COMPLETED, increment cycle_count, and write `machine_cycle_logs`."""
    updated_machine = await db.machines.find_one_and_update(
        {"_id": machine_oid},
        {
            "$set": {"status": MachineStatus.WASH_COMPLETED.value, "updated_at": completed_at},
            "$inc": {"cycle_count": 1},
        },
        return_document=ReturnDocument.AFTER,
    )
    if updated_machine is None:
        return

    store_settings = await settings_service.get_store_settings(db)
    _, tariff_applied = settings_service.resolve_electricity_rate(store_settings, completed_at)
    ser_m = serialize_mongo_doc(updated_machine)
    pricing = MachinePricing.model_validate(ser_m["pricing"])
    energy_profile = MachineEnergyProfile.model_validate(ser_m["energy_profile"])
    snapshot = calculate_initial_pricing_snapshot(
        pricing,
        energy_profile,
        water_temp,
        store_settings=store_settings,
        at_utc=completed_at,
    )
    water_cost = calculate_water_cost_thb(
        energy_profile.water_liters_per_cycle,
        store_settings.water_rate_per_m3_thb,
    )

    await cycle_log_service.record_machine_cycle_log(
        db,
        machine_doc=updated_machine,
        cycle_number=int(updated_machine.get("cycle_count", 1)),
        source=CycleSource.SIMULATOR,
        timing_mode=timing_mode,
        water_temp=water_temp,
        weather_condition=weather_condition,
        started_at=started_at,
        completed_at=completed_at,
        planned_duration_minutes=planned_duration_minutes,
        energy_kwh=quantize_unit(total_kwh),
        electricity_cost_thb=quantize_money(total_elec_cost),
        water_cost_thb=water_cost,
        revenue_thb=snapshot.total_thb,
        tariff_applied=tariff_applied,
        payment_method=payment_method,
        amount_inserted_thb=amount_inserted_thb,
        change_returned_thb=change_returned_thb,
        booking_id=None,
    )


async def unload_machine_laundry(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    ws_manager: WebSocketManager | None,
    machine_id: str,
) -> MachineUnloadResponse:
    """Open cabinet door to unload finished laundry (`WASH_COMPLETED` -> `AVAILABLE`).

    - If a `WASH_COMPLETED` booking is attached to the machine, transitions it to `COMPLETED`
      (recording `picked_up_at` and releasing the machine cleanly).
    - If standalone, directly restores machine status to `AVAILABLE`.
    - Emits a `DOOR_OPENED` telemetry record so the door-sensor audit trail & live UI update.
    """
    machine_oid = str_to_object_id(machine_id)
    machine_doc = await db.machines.find_one({"_id": machine_oid})
    if machine_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    current_status = MachineStatus(machine_doc["status"])
    if current_status != MachineStatus.WASH_COMPLETED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"เครื่อง {machine_doc['code']} ไม่ได้อยู่ในสถานะซักเสร็จ (WASH_COMPLETED) "
                f"— สถานะปัจจุบันคือ {current_status.value}"
            ),
        )

    completed_booking_id: str | None = None
    linked_oid = machine_doc.get("current_booking_id")
    if linked_oid is not None:
        linked_booking = await db.bookings.find_one({"_id": linked_oid})
        if (
            linked_booking is not None
            and linked_booking.get("status") == BookingStatus.WASH_COMPLETED.value
        ):
            booking_id_str = object_id_to_str(linked_oid)
            await booking_service.transition_booking_status(
                db,
                redis_client,
                booking_id_str,
                BookingTransitionRequest(target_status=BookingStatus.COMPLETED),
            )
            completed_booking_id = booking_id_str

    now = utc_now()
    updated_machine = await db.machines.find_one_and_update(
        {"_id": machine_oid},
        {
            "$set": {
                "status": MachineStatus.AVAILABLE.value,
                "current_booking_id": None,
                "updated_at": now,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if updated_machine is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    door_event_emitted = False
    if ws_manager is not None:
        await emit_telemetry(
            db,
            ws_manager,
            TelemetryEmitRequest(
                machine_id=machine_id,
                event_type=TelemetryEventType.DOOR_OPENED,
                power_watts=Decimal("0.0000"),
                water_temp_c=Decimal("27.0000"),
                drum_rpm=0,
                remaining_seconds=0,
                duration_seconds=1,
                target_machine_status=None,
            ),
        )
        door_event_emitted = True

    return MachineUnloadResponse(
        machine=MachineOut.model_validate(serialize_mongo_doc(updated_machine)),
        completed_booking_id=completed_booking_id,
        door_event_emitted=door_event_emitted,
    )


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
    """Simulate a full 6-step compressed wash/dry cycle, writing Time-Series telemetry & cycle log."""
    machine_oid = str_to_object_id(payload.machine_id)
    machine_doc = await db.machines.find_one({"_id": machine_oid})
    if machine_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found.")

    supported_temps = machine_doc.get("supported_temps", [])
    if payload.water_temp.value not in supported_temps:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Temperature {payload.water_temp.value} is not supported by {machine_doc['code']}.",
        )

    linked_booking_id: str | None = payload.booking_id
    if linked_booking_id is None and machine_doc.get("current_booking_id") is not None:
        linked_booking_id = object_id_to_str(machine_doc["current_booking_id"])

    active_booking_doc: dict[str, Any] | None = None
    if linked_booking_id is not None:
        active_booking_doc = await db.bookings.find_one({"_id": str_to_object_id(linked_booking_id)})

    started_at = utc_now()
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
            {"$set": {"status": MachineStatus.RUNNING.value, "updated_at": started_at}},
        )

    store_settings = await settings_service.get_store_settings(db)
    _, tariff_applied = settings_service.resolve_electricity_rate(store_settings, started_at)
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

    completed_at = utc_now()
    updated_booking_id: str | None = None
    if active_booking_doc is not None and linked_booking_id is not None:
        fresh_booking = await db.bookings.find_one({"_id": str_to_object_id(linked_booking_id)})
        if fresh_booking is not None and fresh_booking.get("status") == BookingStatus.RUNNING.value:
            await booking_service.transition_booking_status(
                db,
                redis_client,
                linked_booking_id,
                BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED),
                timing_mode=CycleTimingMode.DEMO,
                weather_condition=WeatherCondition.SUNNY,
                planned_duration_minutes=30,
            )
            updated_booking_id = linked_booking_id
    else:
        await _complete_standalone_cycle_and_log(
            db,
            machine_oid=machine_oid,
            water_temp=payload.water_temp,
            timing_mode=CycleTimingMode.DEMO,
            weather_condition=WeatherCondition.SUNNY,
            started_at=started_at,
            completed_at=completed_at,
            planned_duration_minutes=30,
            total_kwh=total_kwh,
            total_elec_cost=total_elec_cost,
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


class SimulatorCycleManager:
    """Manages independent concurrent background wash/dry simulations (`DEMO` & `REALTIME` modes)."""

    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._meta: dict[str, ActiveCycleInfo] = {}

    def list_active(self) -> list[ActiveCycleInfo]:
        self._prune_finished()
        now = utc_now()
        results: list[ActiveCycleInfo] = []
        for info in self._meta.values():
            remaining = max(0, int(round((info.estimated_finish_at - now).total_seconds())))
            results.append(info.model_copy(update={"remaining_seconds": remaining}))
        return results

    def _prune_finished(self) -> None:
        done_ids = [mid for mid, task in self._tasks.items() if task.done()]
        for mid in done_ids:
            self._tasks.pop(mid, None)
            self._meta.pop(mid, None)

    async def start_cycles(
        self,
        db: AsyncDatabase[dict[str, Any]],
        redis_client: aioredis.Redis | None,
        ws_manager: WebSocketManager,
        payload: MultiCycleStartRequest,
    ) -> MultiCycleStartResponse:
        self._prune_finished()
        started: list[ActiveCycleInfo] = []
        skipped: list[str] = []

        for item in payload.cycles:
            if item.machine_id in self._tasks and not self._tasks[item.machine_id].done():
                skipped.append(item.machine_id)
                continue

            machine_oid = str_to_object_id(item.machine_id)
            machine_doc = await db.machines.find_one({"_id": machine_oid})
            if machine_doc is None:
                skipped.append(item.machine_id)
                continue

            supported_temps = machine_doc.get("supported_temps", [])
            chosen_temp = item.water_temp
            if chosen_temp.value not in supported_temps:
                if not supported_temps:
                    skipped.append(item.machine_id)
                    continue
                chosen_temp = WaterTemperature(supported_temps[0])

            ser_m = serialize_mongo_doc(machine_doc)
            pricing = MachinePricing.model_validate(ser_m["pricing"])
            surcharge = (
                pricing.hot_surcharge_thb
                if chosen_temp == WaterTemperature.HOT
                else pricing.warm_surcharge_thb
                if chosen_temp == WaterTemperature.WARM
                else Decimal("0.00")
            )
            required_thb = quantize_money(pricing.base_price_thb + surcharge)

            if item.payment_inserted_thb is not None:
                inserted_thb = quantize_money(item.payment_inserted_thb)
                if inserted_thb < required_thb:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=(
                            f"ยอดเงินที่หยอดไม่ครบสำหรับ {machine_doc['code']}: "
                            f"หยอดแล้ว {inserted_thb:.2f} บาท / ต้องใช้ {required_thb:.2f} บาท"
                        ),
                    )
                change_thb = quantize_money(inserted_thb - required_thb)
            else:
                inserted_thb = required_thb
                change_thb = Decimal("0.00")

            now = utc_now()
            planned_start = now + timedelta(milliseconds=item.stagger_delay_ms)
            if item.mode == CycleTimingMode.REALTIME:
                total_seconds = item.duration_minutes * 60
                total_steps = max(2, math.ceil(total_seconds / max(1, item.realtime_tick_seconds)) + 1)
            else:
                total_seconds = max(1, int(round((5 * item.step_delay_ms) / 1000.0)))
                total_steps = 6

            estimated_finish = planned_start + timedelta(seconds=total_seconds)

            info = ActiveCycleInfo(
                machine_id=item.machine_id,
                machine_code=str(machine_doc["code"]),
                water_temp=chosen_temp,
                mode=item.mode,
                payment_method=item.payment_method,
                required_amount_thb=required_thb,
                amount_inserted_thb=inserted_thb,
                change_returned_thb=change_thb,
                started_at=planned_start,
                estimated_finish_at=estimated_finish,
                duration_seconds_total=total_seconds,
                remaining_seconds=total_seconds,
                current_step=0,
                total_steps=total_steps,
            )
            self._meta[item.machine_id] = info
            resolved_weather = item.weather_condition
            if resolved_weather is None:
                live_weather = await weather_service.get_current_weather(redis_client)
                resolved_weather = live_weather.weather_condition

            adjusted_item = CycleStartItem(
                machine_id=item.machine_id,
                water_temp=chosen_temp,
                mode=item.mode,
                duration_minutes=item.duration_minutes,
                step_delay_ms=item.step_delay_ms,
                stagger_delay_ms=item.stagger_delay_ms,
                realtime_tick_seconds=item.realtime_tick_seconds,
                weather_condition=resolved_weather,
                payment_method=item.payment_method,
                payment_inserted_thb=inserted_thb,
                booking_id=item.booking_id,
            )

            task = asyncio.create_task(
                self._run_single_background_cycle(
                    db=db,
                    redis_client=redis_client,
                    ws_manager=ws_manager,
                    item=adjusted_item,
                    change_returned_thb=change_thb,
                ),
                name=f"sim-cycle-{machine_doc['code']}-{item.mode.value.lower()}",
            )
            self._tasks[item.machine_id] = task
            started.append(info)

        return MultiCycleStartResponse(started=started, skipped_machine_ids=skipped)

    async def _run_single_background_cycle(
        self,
        *,
        db: AsyncDatabase[dict[str, Any]],
        redis_client: aioredis.Redis | None,
        ws_manager: WebSocketManager,
        item: CycleStartItem,
        change_returned_thb: Decimal = Decimal("0.00"),
    ) -> None:
        try:
            if item.stagger_delay_ms > 0:
                await asyncio.sleep(item.stagger_delay_ms / 1000.0)

            machine_oid = str_to_object_id(item.machine_id)
            machine_doc = await db.machines.find_one({"_id": machine_oid})
            if machine_doc is None:
                return

            linked_booking_id = item.booking_id
            if linked_booking_id is None and machine_doc.get("current_booking_id") is not None:
                linked_booking_id = object_id_to_str(machine_doc["current_booking_id"])

            active_booking_doc: dict[str, Any] | None = None
            if linked_booking_id is not None:
                active_booking_doc = await db.bookings.find_one(
                    {"_id": str_to_object_id(linked_booking_id)}
                )

            real_started_at = utc_now()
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
                    est_finish = (
                        real_started_at + timedelta(seconds=item.duration_minutes * 60)
                        if item.mode == CycleTimingMode.REALTIME
                        else real_started_at
                        + timedelta(seconds=max(1, int(round((5 * item.step_delay_ms) / 1000.0))))
                    )
                    await booking_service.transition_booking_status(
                        db,
                        redis_client,
                        linked_booking_id or "",
                        BookingTransitionRequest(
                            target_status=BookingStatus.RUNNING,
                            payment_method=item.payment_method,
                            amount_inserted_thb=item.payment_inserted_thb,
                            change_returned_thb=change_returned_thb,
                        ),
                        estimated_finish_at=est_finish,
                    )
            else:
                await db.machines.update_one(
                    {"_id": machine_oid},
                    {"$set": {"status": MachineStatus.RUNNING.value, "updated_at": real_started_at}},
                )

            steps = _build_cycle_profile(MachineType(machine_doc["machine_type"]), item.water_temp)
            total_kwh = Decimal("0.0000")
            total_elec_cost = Decimal("0.00")

            if item.mode == CycleTimingMode.REALTIME:
                total_secs = item.duration_minutes * 60
                finish_at = real_started_at + timedelta(seconds=total_secs)
                if item.machine_id in self._meta:
                    self._meta[item.machine_id].started_at = real_started_at
                    self._meta[item.machine_id].estimated_finish_at = finish_at
                    self._meta[item.machine_id].duration_seconds_total = total_secs

                tick_index = 0
                last_tick_at = real_started_at
                while True:
                    now = utc_now()
                    remaining_f = (finish_at - now).total_seconds()
                    if remaining_f <= 0.15:
                        break

                    tick_index += 1
                    elapsed_f = max(0.0, (now - real_started_at).total_seconds())
                    progress = min(0.999, elapsed_f / max(1, total_secs))
                    evt_type, power_w, temp_c, rpm = _profile_stage_for_progress(steps, progress)
                    if tick_index == 1:
                        evt_type = TelemetryEventType.CYCLE_STARTED

                    interval_secs = (
                        max(1, min(3600, int(round((now - last_tick_at).total_seconds()))))
                        if tick_index > 1
                        else min(item.realtime_tick_seconds, max(1, int(round(remaining_f))))
                    )
                    last_tick_at = now
                    remaining_int = max(1, int(round(remaining_f)))

                    if item.machine_id in self._meta:
                        self._meta[item.machine_id].current_step = tick_index
                        self._meta[item.machine_id].remaining_seconds = remaining_int

                    rec = await emit_telemetry(
                        db,
                        ws_manager,
                        TelemetryEmitRequest(
                            machine_id=item.machine_id,
                            event_type=evt_type,
                            power_watts=power_w,
                            water_temp_c=temp_c,
                            drum_rpm=rpm,
                            remaining_seconds=remaining_int,
                            duration_seconds=interval_secs,
                            target_machine_status=MachineStatus.RUNNING,
                        ),
                    )
                    total_kwh += rec.energy_kwh_delta
                    total_elec_cost += rec.estimated_cost_delta_thb

                    sleep_for = min(
                        float(item.realtime_tick_seconds),
                        max(0.05, (finish_at - utc_now()).total_seconds()),
                    )
                    await asyncio.sleep(sleep_for)

                # Emit final CYCLE_COMPLETED point synced to actual wall-clock completion
                final_evt, final_w, final_temp, _, _ = steps[-1]
                final_interval = max(1, min(3600, int(round((utc_now() - last_tick_at).total_seconds()))))
                rec = await emit_telemetry(
                    db,
                    ws_manager,
                    TelemetryEmitRequest(
                        machine_id=item.machine_id,
                        event_type=final_evt,
                        power_watts=final_w,
                        water_temp_c=final_temp,
                        drum_rpm=0,
                        remaining_seconds=0,
                        duration_seconds=final_interval,
                        target_machine_status=None,
                    ),
                )
                total_kwh += rec.energy_kwh_delta
                total_elec_cost += rec.estimated_cost_delta_thb
            else:
                # Compressed DEMO mode (6 steps)
                demo_total_secs = max(1, int(round((5 * item.step_delay_ms) / 1000.0)))
                demo_finish_at = real_started_at + timedelta(seconds=demo_total_secs)
                if item.machine_id in self._meta:
                    self._meta[item.machine_id].started_at = real_started_at
                    self._meta[item.machine_id].estimated_finish_at = demo_finish_at
                    self._meta[item.machine_id].duration_seconds_total = demo_total_secs

                for idx, (evt_type, power_w, temp_c, rpm, rem_sec) in enumerate(steps):
                    is_last = idx == len(steps) - 1
                    if item.machine_id in self._meta:
                        self._meta[item.machine_id].current_step = idx + 1

                    rec = await emit_telemetry(
                        db,
                        ws_manager,
                        TelemetryEmitRequest(
                            machine_id=item.machine_id,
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

                    if not is_last and item.step_delay_ms > 0:
                        await asyncio.sleep(item.step_delay_ms / 1000.0)

            final_weather = item.weather_condition or WeatherCondition.SUNNY
            completed_at = utc_now()
            if active_booking_doc is not None and linked_booking_id is not None:
                fresh_booking = await db.bookings.find_one(
                    {"_id": str_to_object_id(linked_booking_id)}
                )
                if fresh_booking is not None and fresh_booking.get("status") == BookingStatus.RUNNING.value:
                    await booking_service.transition_booking_status(
                        db,
                        redis_client,
                        linked_booking_id,
                        BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED),
                        timing_mode=item.mode,
                        weather_condition=final_weather,
                        planned_duration_minutes=item.duration_minutes,
                        payment_method=item.payment_method,
                        amount_inserted_thb=item.payment_inserted_thb,
                        change_returned_thb=change_returned_thb,
                    )
            else:
                await _complete_standalone_cycle_and_log(
                    db,
                    machine_oid=machine_oid,
                    water_temp=item.water_temp,
                    timing_mode=item.mode,
                    weather_condition=final_weather,
                    started_at=real_started_at,
                    completed_at=completed_at,
                    planned_duration_minutes=item.duration_minutes,
                    total_kwh=total_kwh,
                    total_elec_cost=total_elec_cost,
                    payment_method=item.payment_method,
                    amount_inserted_thb=item.payment_inserted_thb,
                    change_returned_thb=change_returned_thb,
                )
        except asyncio.CancelledError:
            try:
                machine_oid = str_to_object_id(item.machine_id)
                machine_doc = await db.machines.find_one({"_id": machine_oid})
                if machine_doc is not None:
                    has_booking = machine_doc.get("current_booking_id") is not None
                    await emit_telemetry(
                        db,
                        ws_manager,
                        TelemetryEmitRequest(
                            machine_id=item.machine_id,
                            event_type=TelemetryEventType.DOOR_OPENED,
                            power_watts=Decimal("0.0000"),
                            water_temp_c=Decimal("27.0000"),
                            drum_rpm=0,
                            remaining_seconds=0,
                            duration_seconds=1,
                            target_machine_status=None if has_booking else MachineStatus.AVAILABLE,
                        ),
                    )
            except Exception:  # noqa: BLE001
                pass
            raise
        finally:
            self._tasks.pop(item.machine_id, None)
            self._meta.pop(item.machine_id, None)

    async def stop_cycles(self, payload: MultiCycleStopRequest) -> MultiCycleStopResponse:
        self._prune_finished()
        if payload.stop_all:
            target_ids = list(self._tasks.keys())
        else:
            target_ids = [mid for mid in (payload.machine_ids or []) if mid in self._tasks]

        tasks_to_await: list[asyncio.Task[None]] = []
        for mid in target_ids:
            task = self._tasks.get(mid)
            if task is not None and not task.done():
                task.cancel()
                tasks_to_await.append(task)

        for task in tasks_to_await:
            try:
                await task
            except asyncio.CancelledError:
                pass

        return MultiCycleStopResponse(stopped_machine_ids=target_ids)

    async def stop_all(self) -> None:
        await self.stop_cycles(MultiCycleStopRequest(stop_all=True))
