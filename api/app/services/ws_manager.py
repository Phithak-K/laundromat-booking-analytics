"""WebSocket hub bridging MongoDB Replica Set Change Streams to browser clients.

IMPORTANT:
  - Change Streams watch ONLY `CHANGE_STREAM_COLLECTIONS` (`machines`, `bookings`, `holding_slots`).
  - Do NOT open a Change Stream on the Time-Series collection `machine_telemetry`
    (MongoDB does not support Change Streams on Time-Series collections; telemetry
    updates are persisted and pushed directly via `broadcast_json` from `simulator_service.py`).
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import WebSocket
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from app.utils.serializers import serialize_mongo_doc

logger = logging.getLogger(__name__)

# MongoDB Change Streams are intentionally scoped to standard document collections ONLY.
CHANGE_STREAM_COLLECTIONS: tuple[str, ...] = (
    "machines",
    "bookings",
    "holding_slots",
)


def _json_safe(value: Any) -> Any:
    """Convert serialized MongoDB dicts (Decimals, datetimes) into JSON-safe primitives."""
    return json.loads(json.dumps(value, default=str))


class WebSocketManager:
    """Tracks connected WebSocket clients and broadcasts live JSON events."""

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._lock = asyncio.Lock()
        self._watcher_tasks: list[asyncio.Task[None]] = []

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
        safe_payload = _json_safe(payload)
        async with self._lock:
            targets = list(self._connections)

        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(safe_payload)
            except Exception:  # noqa: BLE001
                stale.append(ws)

        if stale:
            async with self._lock:
                for ws in stale:
                    self._connections.discard(ws)

    async def _watch_single_collection(
        self,
        db: AsyncDatabase[dict[str, Any]],
        collection_name: str,
    ) -> None:
        """Watch a single standard document collection with resume-token retry."""
        resume_token: dict[str, Any] | None = None
        while True:
            try:
                watch_kwargs: dict[str, Any] = {
                    "full_document": "updateLookup",
                    "max_await_time_ms": 2000,
                }
                if resume_token is not None:
                    watch_kwargs["resume_after"] = resume_token

                async with await db[collection_name].watch(**watch_kwargs) as stream:
                    logger.info("MongoDB Change Stream active on '%s'.", collection_name)
                    async for change in stream:
                        resume_token = change.get("_id")
                        full_doc = change.get("fullDocument")
                        serialized_doc = (
                            serialize_mongo_doc(full_doc) if isinstance(full_doc, dict) else None
                        )
                        # Strip internal `pin_hash` if present on `holding_slots`
                        if isinstance(serialized_doc, dict) and "pin_hash" in serialized_doc:
                            serialized_doc["has_pin"] = bool(serialized_doc.pop("pin_hash"))

                        await self.broadcast_json(
                            {
                                "type": "change_stream",
                                "collection": collection_name,
                                "operation": str(change.get("operationType", "unknown")),
                                "document": serialized_doc,
                            }
                        )
            except asyncio.CancelledError:
                logger.info("Stopping MongoDB Change Stream watcher on '%s'.", collection_name)
                raise
            except PyMongoError as exc:
                logger.warning(
                    "Change Stream error on '%s' (%s); retrying in 3s...",
                    collection_name,
                    exc,
                )
                await asyncio.sleep(3.0)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Unexpected Change Stream error on '%s' (%s); retrying in 5s...",
                    collection_name,
                    exc,
                )
                await asyncio.sleep(5.0)

    async def start_change_stream_watcher(self, db: AsyncDatabase[dict[str, Any]] | None) -> None:
        """Start resilient MongoDB Change Streams on `machines`, `bookings`, and `holding_slots`."""
        if db is None:
            logger.info("Skipping Change Stream watchers because MongoDB is unavailable.")
            return

        try:
            hello = await db.command("hello")
            if not (hello.get("setName") and hello.get("isWritablePrimary")):
                logger.info("Skipping Change Stream watchers because Replica Set PRIMARY is not active.")
                return
        except Exception as exc:  # noqa: BLE001
            logger.info("Skipping Change Stream watchers (%s).", exc)
            return

        await self.stop_change_stream_watcher(close_sockets=False)
        for coll_name in CHANGE_STREAM_COLLECTIONS:
            task = asyncio.create_task(
                self._watch_single_collection(db, coll_name),
                name=f"change-stream-{coll_name}",
            )
            self._watcher_tasks.append(task)
        logger.info("Started MongoDB Change Stream watchers for %s.", ", ".join(CHANGE_STREAM_COLLECTIONS))

    async def stop_change_stream_watcher(self, *, close_sockets: bool = True) -> None:
        """Cancel background Change Stream tasks and optionally close active sockets."""
        for task in self._watcher_tasks:
            if not task.done():
                task.cancel()
        for task in self._watcher_tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._watcher_tasks.clear()

        if not close_sockets:
            return

        async with self._lock:
            sockets = list(self._connections)
            self._connections.clear()

        for ws in sockets:
            try:
                await ws.close()
            except Exception:  # noqa: BLE001
                pass
