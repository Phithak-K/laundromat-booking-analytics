"""MongoDB (PyMongo Native AsyncMongoClient) and Redis connection management.

Uses `from pymongo import AsyncMongoClient` (pymongo>=4.13) — never deprecated `motor`.
Creates MongoDB indexes and the `machine_telemetry` Time-Series collection idempotently.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import HTTPException, Request, status
from pymongo import ASCENDING, DESCENDING, AsyncMongoClient
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import CollectionInvalid, PyMongoError
import redis.asyncio as aioredis

from app.config import Settings

logger = logging.getLogger(__name__)

TELEMETRY_COLLECTION = "machine_telemetry"
TELEMETRY_TTL_SECONDS = 60 * 60 * 24 * 30  # 30 days

# MongoDB partialFilterExpression does NOT support $ne / $nin; always enumerate with $in.
ACTIVE_BOOKING_STATUSES: list[str] = [
    "RESERVED",
    "CHECKED_IN",
    "RUNNING",
    "WASH_COMPLETED",
    "MOVED_TO_HOLDING",
]
ACTIVE_BOOKINGS_PARTIAL_FILTER: dict[str, Any] = {
    "status": {"$in": ACTIVE_BOOKING_STATUSES}
}
# Explicitly non-unique: Phase 2 supports multiple non-overlapping bookings per machine_id.
ACTIVE_BOOKINGS_PARTIAL_INDEX_SPEC: dict[str, Any] = {
    "name": "idx_bookings_active_machine_partial",
    "unique": False,
    "partialFilterExpression": ACTIVE_BOOKINGS_PARTIAL_FILTER,
}


class DatabaseManager:
    """Lifecycle container for PyMongo AsyncMongoClient and async Redis client."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.mongo_client: AsyncMongoClient[dict[str, Any]] | None = None
        self.db: AsyncDatabase[dict[str, Any]] | None = None
        self.redis: aioredis.Redis | None = None

    async def connect(self) -> None:
        """Initialize MongoDB AsyncMongoClient and Redis async client."""
        self.mongo_client = AsyncMongoClient(
            self.settings.mongo_uri,
            serverSelectionTimeoutMS=self.settings.mongo_server_selection_timeout_ms,
            tz_aware=True,
        )
        self.db = self.mongo_client[self.settings.mongo_db_name]

        self.redis = aioredis.from_url(
            self.settings.redis_url,
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=3,
            socket_timeout=3,
        )

        # Wait/retry until MongoDB Replica Set PRIMARY is writable before creating indexes
        primary_ready = await self._wait_for_mongo_primary()
        if primary_ready:
            logger.info("Connected to MongoDB PRIMARY for database '%s'.", self.settings.mongo_db_name)
            await self.ensure_indexes()
        else:
            logger.warning(
                "MongoDB PRIMARY not ready during startup. API will run in degraded health mode."
            )

        # Verify Redis connectivity
        try:
            await self.redis.ping()
            logger.info("Connected to Redis at %s.", self.settings.redis_url)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Redis unreachable during startup (%s). Ephemeral lock features will be degraded.",
                exc,
            )

    async def _wait_for_mongo_primary(self) -> bool:
        """Retry `hello` until MongoDB is reachable and reports `isWritablePrimary=True`."""
        if self.db is None:
            return False

        attempts = max(1, self.settings.mongo_startup_retries)
        for attempt in range(1, attempts + 1):
            try:
                hello = await self.db.command("hello")
                if bool(hello.get("isWritablePrimary", False)):
                    return True
                logger.info(
                    "MongoDB reachable (attempt %d/%d) but waiting for rs0 PRIMARY election...",
                    attempt,
                    attempts,
                )
            except PyMongoError as exc:
                logger.info(
                    "Waiting for MongoDB connection (attempt %d/%d): %s",
                    attempt,
                    attempts,
                    exc,
                )
            if attempt < attempts:
                await asyncio.sleep(self.settings.mongo_startup_retry_delay_s)
        return False

    async def ensure_indexes(self) -> None:
        """Create Time-Series collection and operational indexes idempotently."""
        if self.db is None:
            return

        existing_collections = set(await self.db.list_collection_names())

        if TELEMETRY_COLLECTION not in existing_collections:
            try:
                await self.db.create_collection(
                    TELEMETRY_COLLECTION,
                    timeseries={
                        "timeField": "timestamp",
                        "metaField": "meta",
                        "granularity": "seconds",
                    },
                    expireAfterSeconds=TELEMETRY_TTL_SECONDS,
                )
                logger.info("Created MongoDB Time-Series collection '%s'.", TELEMETRY_COLLECTION)
            except CollectionInvalid:
                logger.info("Time-Series collection '%s' already exists.", TELEMETRY_COLLECTION)

        # machines indexes
        await self.db.machines.create_index([("code", ASCENDING)], unique=True, name="uq_machines_code")
        await self.db.machines.create_index(
            [("status", ASCENDING), ("machine_type", ASCENDING), ("capacity_kg", ASCENDING)],
            name="idx_machines_status_type_capacity",
        )

        # bookings indexes
        await self.db.bookings.create_index(
            [("booking_code", ASCENDING)], unique=True, name="uq_bookings_code"
        )
        await self.db.bookings.create_index(
            [("machine_id", ASCENDING), ("status", ASCENDING)],
            name="idx_bookings_machine_status",
        )
        await self.db.bookings.create_index(
            [("status", ASCENDING), ("created_at", DESCENDING)],
            name="idx_bookings_status_created",
        )
        # Non-unique partial index: speeds up active-queue lookups while allowing future non-overlapping slots
        await self.db.bookings.create_index(
            [("machine_id", ASCENDING), ("created_at", DESCENDING)],
            **ACTIVE_BOOKINGS_PARTIAL_INDEX_SPEC,
        )
        await self.db.bookings.create_index(
            [("hold_expires_at", ASCENDING)],
            sparse=True,
            name="idx_bookings_hold_expires_sparse",
        )

        # holding_slots indexes (polymorphic BASKET | LOCKER)
        await self.db.holding_slots.create_index(
            [("slot_code", ASCENDING)], unique=True, name="uq_holding_slots_code"
        )
        await self.db.holding_slots.create_index(
            [("slot_type", ASCENDING), ("status", ASCENDING)],
            name="idx_holding_slots_type_status",
        )

        # machine_telemetry Time-Series secondary index
        await self.db[TELEMETRY_COLLECTION].create_index(
            [("meta.machine_code", ASCENDING), ("timestamp", DESCENDING)],
            name="idx_telemetry_machine_time",
        )
        logger.info("Ensured MongoDB indexes and Time-Series collection.")

    async def check_mongo_health(self) -> tuple[bool, str | None, bool, str | None]:
        """Return (connected, replica_set_name, is_primary, detail)."""
        if self.db is None:
            return False, None, False, "Mongo client not initialized"
        try:
            hello = await self.db.command("hello")
            return (
                True,
                hello.get("setName"),
                bool(hello.get("isWritablePrimary", False)),
                None,
            )
        except Exception as exc:  # noqa: BLE001
            return False, None, False, str(exc)

    async def check_redis_health(self) -> tuple[bool, str | None]:
        """Return (connected, detail)."""
        if self.redis is None:
            return False, "Redis client not initialized"
        try:
            pong = await self.redis.ping()
            return bool(pong), None
        except Exception as exc:  # noqa: BLE001
            return False, str(exc)

    async def close(self) -> None:
        """Gracefully close async MongoDB and Redis clients."""
        if self.redis is not None:
            await self.redis.aclose()
            self.redis = None
        if self.mongo_client is not None:
            await self.mongo_client.close()
            self.mongo_client = None
            self.db = None
        logger.info("Closed MongoDB and Redis connections.")


def get_db_manager(request: Request) -> DatabaseManager:
    """FastAPI dependency returning the app's DatabaseManager."""
    manager: DatabaseManager | None = getattr(request.app.state, "db_manager", None)
    if manager is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="DatabaseManager is not initialized.",
        )
    return manager


def get_mongo_db(request: Request) -> AsyncDatabase[dict[str, Any]]:
    """FastAPI dependency returning the active AsyncDatabase."""
    manager = get_db_manager(request)
    if manager.db is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="MongoDB connection is unavailable.",
        )
    return manager.db
