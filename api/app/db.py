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
CYCLE_LOGS_COLLECTION = "machine_cycle_logs"
USERS_COLLECTION = "users"
MAINTENANCE_LOGS_COLLECTION = "maintenance_logs"
AUDIT_LOGS_COLLECTION = "audit_logs"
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

# Database-level MongoDB $jsonSchema validators for core document collections
COLLECTION_JSON_SCHEMAS: dict[str, dict[str, Any]] = {
    "machines": {
        "bsonType": "object",
        "required": [
            "code",
            "label",
            "machine_type",
            "capacity_kg",
            "status",
            "pricing",
            "energy_profile",
            "cycle_count",
            "updated_at",
        ],
        "properties": {
            "code": {"bsonType": "string", "minLength": 2, "maxLength": 20},
            "label": {"bsonType": "string", "minLength": 2, "maxLength": 80},
            "machine_type": {"enum": ["WASHER", "DRYER"]},
            "capacity_kg": {"bsonType": "int", "minimum": 5, "maximum": 50},
            "status": {
                "enum": [
                    "AVAILABLE",
                    "RESERVED",
                    "RUNNING",
                    "WASH_COMPLETED",
                    "OFFLINE",
                    "MAINTENANCE",
                ]
            },
            "cycle_count": {"bsonType": "int", "minimum": 0},
            "last_maintained_cycle_count": {"bsonType": "int", "minimum": 0},
            "last_maintained_at": {"bsonType": ["date", "null"]},
            "maintenance_threshold_cycles": {"bsonType": "int", "minimum": 10},
            "pricing": {
                "bsonType": "object",
                "required": ["base_price_thb", "warm_surcharge_thb", "hot_surcharge_thb"],
                "properties": {
                    "base_price_thb": {"bsonType": "decimal"},
                    "warm_surcharge_thb": {"bsonType": "decimal"},
                    "hot_surcharge_thb": {"bsonType": "decimal"},
                },
            },
            "energy_profile": {
                "bsonType": "object",
                "required": [
                    "cold_kwh_per_cycle",
                    "warm_kwh_per_cycle",
                    "hot_kwh_per_cycle",
                    "water_liters_per_cycle",
                ],
                "properties": {
                    "cold_kwh_per_cycle": {"bsonType": "decimal"},
                    "warm_kwh_per_cycle": {"bsonType": "decimal"},
                    "hot_kwh_per_cycle": {"bsonType": "decimal"},
                    "water_liters_per_cycle": {"bsonType": "decimal"},
                },
            },
        },
    },
    "bookings": {
        "bsonType": "object",
        "required": [
            "booking_code",
            "machine_id",
            "machine_code",
            "customer_alias",
            "water_temp",
            "status",
            "pricing_snapshot",
            "created_at",
            "updated_at",
        ],
        "properties": {
            "booking_code": {"bsonType": "string", "minLength": 4},
            "machine_id": {"bsonType": "objectId"},
            "machine_code": {"bsonType": "string"},
            "customer_alias": {"bsonType": "string", "minLength": 2, "maxLength": 60},
            "booking_mode": {"enum": ["IMMEDIATE", "SCHEDULED"]},
            "water_temp": {"enum": ["COLD", "WARM", "HOT"]},
            "status": {
                "enum": [
                    "RESERVED",
                    "CHECKED_IN",
                    "RUNNING",
                    "WASH_COMPLETED",
                    "MOVED_TO_HOLDING",
                    "COMPLETED",
                    "CANCELLED",
                    "EXPIRED",
                ]
            },
            "pricing_snapshot": {
                "bsonType": "object",
                "required": [
                    "base_price_thb",
                    "temp_surcharge_thb",
                    "estimated_energy_cost_thb",
                    "total_thb",
                ],
                "properties": {
                    "base_price_thb": {"bsonType": "decimal"},
                    "temp_surcharge_thb": {"bsonType": "decimal"},
                    "estimated_energy_cost_thb": {"bsonType": "decimal"},
                    "total_thb": {"bsonType": "decimal"},
                },
            },
        },
    },
    "holding_slots": {
        "bsonType": "object",
        "required": ["slot_code", "slot_type", "zone", "status", "updated_at"],
        "properties": {
            "slot_code": {"bsonType": "string", "minLength": 2, "maxLength": 20},
            "slot_type": {"enum": ["BASKET", "LOCKER"]},
            "zone": {"bsonType": "string", "minLength": 2, "maxLength": 60},
            "status": {"enum": ["EMPTY", "OCCUPIED", "MAINTENANCE"]},
            "pin_hash": {"bsonType": ["string", "null"]},
            "pin_expires_at": {"bsonType": ["date", "null"]},
        },
    },
    "store_settings": {
        "bsonType": "object",
        "required": [
            "electricity_rate_mode",
            "flat_rate_per_kwh_thb",
            "tou_on_peak_rate_per_kwh_thb",
            "tou_off_peak_rate_per_kwh_thb",
            "water_rate_per_m3_thb",
            "holding_grace_period_minutes",
            "updated_at",
        ],
        "properties": {
            "electricity_rate_mode": {"enum": ["FLAT", "TOU"]},
            "flat_rate_per_kwh_thb": {"bsonType": "decimal"},
            "tou_on_peak_rate_per_kwh_thb": {"bsonType": "decimal"},
            "tou_off_peak_rate_per_kwh_thb": {"bsonType": "decimal"},
            "water_rate_per_m3_thb": {"bsonType": "decimal"},
            "holding_grace_period_minutes": {"bsonType": "int", "minimum": 5, "maximum": 60},
        },
    },
    "machine_cycle_logs": {
        "bsonType": "object",
        "required": [
            "machine_id",
            "machine_code",
            "machine_type",
            "capacity_kg",
            "cycle_number",
            "source",
            "timing_mode",
            "water_temp",
            "weather_condition",
            "is_weekend",
            "started_at",
            "completed_at",
            "planned_duration_minutes",
            "actual_duration_seconds",
            "energy_kwh",
            "electricity_cost_thb",
            "water_cost_thb",
            "total_utility_cost_thb",
            "revenue_thb",
            "gross_margin_thb",
            "tariff_applied",
        ],
        "properties": {
            "machine_id": {"bsonType": "objectId"},
            "machine_code": {"bsonType": "string", "minLength": 2, "maxLength": 20},
            "machine_type": {"enum": ["WASHER", "DRYER"]},
            "capacity_kg": {"bsonType": "int", "minimum": 5, "maximum": 50},
            "cycle_number": {"bsonType": "int", "minimum": 1},
            "source": {"enum": ["BOOKING", "SIMULATOR", "SYNTHETIC_HISTORY"]},
            "timing_mode": {"enum": ["DEMO", "REALTIME"]},
            "water_temp": {"enum": ["COLD", "WARM", "HOT"]},
            "weather_condition": {"enum": ["SUNNY", "CLOUDY", "RAINY"]},
            "is_weekend": {"bsonType": "bool"},
            "started_at": {"bsonType": "date"},
            "completed_at": {"bsonType": "date"},
            "planned_duration_minutes": {"bsonType": "int", "minimum": 1, "maximum": 240},
            "actual_duration_seconds": {"bsonType": "int", "minimum": 0},
            "energy_kwh": {"bsonType": "decimal"},
            "electricity_cost_thb": {"bsonType": "decimal"},
            "water_cost_thb": {"bsonType": "decimal"},
            "total_utility_cost_thb": {"bsonType": "decimal"},
            "revenue_thb": {"bsonType": "decimal"},
            "gross_margin_thb": {"bsonType": "decimal"},
            "tariff_applied": {"enum": ["FLAT", "TOU_ON_PEAK", "TOU_OFF_PEAK"]},
        },
    },
    "users": {
        "bsonType": "object",
        "required": [
            "email",
            "display_name",
            "password_hash",
            "role",
            "email_notifications_enabled",
            "created_at",
            "updated_at",
        ],
        "properties": {
            "email": {"bsonType": "string", "minLength": 5, "maxLength": 120},
            "display_name": {"bsonType": "string", "minLength": 2, "maxLength": 60},
            "password_hash": {"bsonType": "string", "minLength": 16},
            "role": {"enum": ["CUSTOMER", "OWNER"]},
            "email_notifications_enabled": {"bsonType": "bool"},
            "created_at": {"bsonType": "date"},
            "updated_at": {"bsonType": "date"},
        },
    },
    "maintenance_logs": {
        "bsonType": "object",
        "required": [
            "machine_id",
            "machine_code",
            "machine_type",
            "maintenance_type",
            "performed_by",
            "notes",
            "cost_thb",
            "cycles_at_maintenance",
            "cycles_since_previous",
            "counter_reset",
            "next_threshold_cycles",
            "performed_at",
        ],
        "properties": {
            "machine_id": {"bsonType": "objectId"},
            "machine_code": {"bsonType": "string", "minLength": 2, "maxLength": 20},
            "machine_type": {"enum": ["WASHER", "DRYER"]},
            "maintenance_type": {
                "enum": ["DRUM_CLEAN", "BELT_CHECK", "FILTER_CLEAN", "REPAIR", "INSPECTION"]
            },
            "performed_by": {"bsonType": "string", "minLength": 2, "maxLength": 60},
            "notes": {"bsonType": "string", "maxLength": 300},
            "cost_thb": {"bsonType": "decimal"},
            "cycles_at_maintenance": {"bsonType": "int", "minimum": 0},
            "cycles_since_previous": {"bsonType": "int", "minimum": 0},
            "counter_reset": {"bsonType": "bool"},
            "next_threshold_cycles": {"bsonType": "int", "minimum": 10},
            "performed_at": {"bsonType": "date"},
        },
    },
    "audit_logs": {
        "bsonType": "object",
        "required": [
            "action",
            "severity",
            "actor",
            "target_type",
            "target_id",
            "summary",
            "changes",
            "created_at",
        ],
        "properties": {
            "action": {
                "enum": [
                    "LOCKER_MANUAL_OVERRIDE",
                    "TARIFF_SETTINGS_UPDATED",
                    "MAINTENANCE_RECORDED",
                    "MACHINE_UPDATED",
                    "BOOKING_OWNER_CANCELLED",
                    "SYSTEM_RECOVERY",
                ]
            },
            "severity": {"enum": ["INFO", "MEDIUM", "HIGH"]},
            "actor": {"bsonType": "string", "minLength": 1, "maxLength": 60},
            "target_type": {"bsonType": "string", "minLength": 1, "maxLength": 40},
            "target_id": {"bsonType": "string", "minLength": 1, "maxLength": 60},
            "summary": {"bsonType": "string", "minLength": 1, "maxLength": 300},
            "changes": {"bsonType": "object"},
            "created_at": {"bsonType": "date"},
        },
    },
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

        # Provision standard collections and apply MongoDB $jsonSchema validators idempotently
        for coll_name, json_schema in COLLECTION_JSON_SCHEMAS.items():
            validator_doc = {"$jsonSchema": json_schema}
            if coll_name not in existing_collections:
                try:
                    await self.db.create_collection(
                        coll_name,
                        validator=validator_doc,
                        validationLevel="moderate",
                        validationAction="error",
                    )
                    logger.info("Created collection '%s' with $jsonSchema validator.", coll_name)
                except CollectionInvalid:
                    await self.db.command(
                        {
                            "collMod": coll_name,
                            "validator": validator_doc,
                            "validationLevel": "moderate",
                            "validationAction": "error",
                        }
                    )
            else:
                await self.db.command(
                    {
                        "collMod": coll_name,
                        "validator": validator_doc,
                        "validationLevel": "moderate",
                        "validationAction": "error",
                    }
                )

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
        # Non-unique partial index: speeds up active-queue lookups while allowing non-overlapping slots
        await self.db.bookings.create_index(
            [("machine_id", ASCENDING), ("created_at", DESCENDING)],
            **ACTIVE_BOOKINGS_PARTIAL_INDEX_SPEC,
        )
        # Time-range schedule index for fast IXSCAN overlap checks (paired with Redis lock + transaction)
        await self.db.bookings.create_index(
            [
                ("machine_id", ASCENDING),
                ("wash_start_at", ASCENDING),
                ("wash_end_at", ASCENDING),
            ],
            name="idx_bookings_machine_schedule",
            unique=False,
            partialFilterExpression=ACTIVE_BOOKINGS_PARTIAL_FILTER,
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

        # machine_cycle_logs immutable cycle ledger indexes
        await self.db[CYCLE_LOGS_COLLECTION].create_index(
            [("machine_id", ASCENDING), ("completed_at", DESCENDING)],
            name="idx_cycle_logs_machine_completed",
        )
        await self.db[CYCLE_LOGS_COLLECTION].create_index(
            [("completed_at", DESCENDING)],
            name="idx_cycle_logs_completed",
        )
        await self.db[CYCLE_LOGS_COLLECTION].create_index(
            [("source", ASCENDING), ("weather_condition", ASCENDING), ("completed_at", DESCENDING)],
            name="idx_cycle_logs_source_weather",
        )

        # users unique email index
        await self.db[USERS_COLLECTION].create_index(
            [("email", ASCENDING)],
            unique=True,
            name="uq_users_email",
        )

        # maintenance_logs immutable service history indexes
        await self.db[MAINTENANCE_LOGS_COLLECTION].create_index(
            [("machine_id", ASCENDING), ("performed_at", DESCENDING)],
            name="idx_maintenance_logs_machine_time",
        )
        await self.db[MAINTENANCE_LOGS_COLLECTION].create_index(
            [("performed_at", DESCENDING)],
            name="idx_maintenance_logs_time",
        )

        # audit_logs immutable security & operations trail indexes
        await self.db[AUDIT_LOGS_COLLECTION].create_index(
            [("created_at", DESCENDING)],
            name="idx_audit_logs_created",
        )
        await self.db[AUDIT_LOGS_COLLECTION].create_index(
            [("action", ASCENDING), ("created_at", DESCENDING)],
            name="idx_audit_logs_action_created",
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
