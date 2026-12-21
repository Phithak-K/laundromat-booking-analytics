"""Virtual IoT telemetry simulator service writing to MongoDB Time-Series collection.

TODO(iot-simulator):
  - Add automated cycle playback (e.g., 30-minute wash compressed into 30 seconds)
    emitting realistic heating-element power curves for COLD / WARM / HOT washes.
  - Update Redis countdown keys (`countdown:machine:{machine_id}`) on each tick.
  - Let MongoDB Change Streams automatically push machine state transitions to WebSockets.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase

from app.db import TELEMETRY_COLLECTION
from app.schemas import TelemetryEmitRequest, TelemetryRecordOut
from app.services.ws_manager import WebSocketManager
from app.utils.serializers import (
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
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
        "estimated_cost_delta_thb": payload.estimated_cost_delta_thb,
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
