"""WebSocket hub skeleton designed to bridge MongoDB Change Streams to browser clients."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import WebSocket
from pymongo.asynchronous.database import AsyncDatabase

logger = logging.getLogger(__name__)

# MongoDB Change Streams are intentionally scoped to standard document collections ONLY.
# Time-Series collections (`machine_telemetry`) do NOT support Change Streams; simulated
# telemetry events are persisted by `simulator_service.py` and pushed directly via `broadcast_json`.
CHANGE_STREAM_COLLECTIONS: tuple[str, ...] = (
    "machines",
    "bookings",
    "holding_slots",
)


class WebSocketManager:
    """Tracks connected WebSocket clients and broadcasts live JSON events."""

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._lock = asyncio.Lock()
        self._watcher_task: asyncio.Task[None] | None = None

    @property
    def active_connections(self) -> int:
        return len(self._connections)

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections.add(websocket)
        logger.debug("WebSocket client connected (total=%d).", self.active_connections)

    async def disconnect(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._connections.discard(websocket)
        logger.debug("WebSocket client disconnected (total=%d).", self.active_connections)

    async def broadcast_json(self, payload: dict[str, Any]) -> None:
        """Broadcast a JSON-serializable dict to all connected clients, pruning broken sockets."""
        async with self._lock:
            targets = list(self._connections)

        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:  # noqa: BLE001
                stale.append(ws)

        if stale:
            async with self._lock:
                for ws in stale:
                    self._connections.discard(ws)

    async def start_change_stream_watcher(self, db: AsyncDatabase[dict[str, Any]] | None) -> None:
        """Placeholder hook for MongoDB Replica Set Change Streams fan-out.

        IMPORTANT:
          - Watch ONLY `CHANGE_STREAM_COLLECTIONS` (`machines`, `bookings`, `holding_slots`).
          - Do NOT open a Change Stream on the Time-Series collection `machine_telemetry`
            (MongoDB does not support Change Streams on Time-Series collections; telemetry
            updates are pushed straight to this hub from `simulator_service.py`).

        TODO(nosql-realtime):
          - Launch resilient background tasks watching `machines`, `bookings`, and `holding_slots`
            with `full_document="updateLookup"` and a persisted resume token.
          - Normalize BSON ObjectId/Decimal128 payloads via `serialize_mongo_doc` and call
            `self.broadcast_json(...)` on status changes so `/book` and `/owner` update in real time.
        """
        _ = db
        logger.info("WebSocket hub ready (MongoDB Change Streams watcher deferred to next phase).")

    async def stop_change_stream_watcher(self) -> None:
        """Cancel background Change Stream task if running and close active sockets."""
        if self._watcher_task is not None and not self._watcher_task.done():
            self._watcher_task.cancel()
            try:
                await self._watcher_task
            except asyncio.CancelledError:
                pass
        self._watcher_task = None

        async with self._lock:
            sockets = list(self._connections)
            self._connections.clear()

        for ws in sockets:
            try:
                await ws.close()
            except Exception:  # noqa: BLE001
                pass
