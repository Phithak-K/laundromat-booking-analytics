"""Phase 1 workflow tests: Redis TTL hold locks, atomic booking, $inc cycle_count,
$jsonSchema validators, and Graceful Turnover multi-document ACID transactions.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import timedelta
from decimal import Decimal
import json
from typing import Any

from bson import Decimal128, ObjectId
from fastapi import HTTPException
from pydantic import ValidationError
import pytest

from app.db import (
    AUDIT_LOGS_COLLECTION,
    COLLECTION_JSON_SCHEMAS,
    CYCLE_LOGS_COLLECTION,
    MAINTENANCE_LOGS_COLLECTION,
    TELEMETRY_COLLECTION,
    USERS_COLLECTION,
)
from app.schemas import (
    AuditAction,
    AuditSeverity,
    BookingCreate,
    BookingMode,
    BookingStatus,
    BookingTransitionRequest,
    ElectricityRateMode,
    HoldingSlotAssignRequest,
    HoldingSlotReleaseRequest,
    HoldingSlotStatus,
    HoldingSlotType,
    MachineStatus,
    MachineType,
    MaintenanceRecordCreate,
    MaintenanceType,
    StoreSettingsUpdate,
    WaterTemperature,
)
from app.services import audit_service, booking_service, holding_service, maintenance_service, settings_service
from app.utils.security import generate_locker_pin, hash_locker_pin, verify_locker_pin
from app.utils.serializers import prepare_mongo_doc, utc_now


# ---------------------------------------------------------------------------
# Lightweight in-memory Async MongoDB + Redis fakes for deterministic unit tests
# ---------------------------------------------------------------------------


def _matches_filter(doc: dict[str, Any], flt: dict[str, Any]) -> bool:
    for key, cond in flt.items():
        val = doc.get(key)
        if isinstance(cond, dict):
            for op, target in cond.items():
                if op == "$lt":
                    if val is None or not (val < target):
                        return False
                elif op == "$gt":
                    if val is None or not (val > target):
                        return False
                elif op == "$lte":
                    if val is None or not (val <= target):
                        return False
                elif op == "$gte":
                    if val is None or not (val >= target):
                        return False
                elif op == "$in":
                    if val not in target:
                        return False
                elif op == "$nin":
                    if val in target:
                        return False
                elif op == "$ne":
                    if val == target:
                        return False
                elif op == "$regex":
                    import re
                    if not isinstance(val, str) or not re.search(target, val):
                        return False
                else:
                    raise NotImplementedError(f"Unsupported operator in test fake: {op}")
        else:
            if val != cond:
                return False
    return True


def _apply_update(doc: dict[str, Any], update: dict[str, Any]) -> None:
    if "$set" in update:
        for key, value in update["$set"].items():
            doc[key] = value
    if "$inc" in update:
        for key, delta in update["$inc"].items():
            doc[key] = int(doc.get(key, 0)) + int(delta)


class _FakeInsertResult:
    def __init__(self, inserted_id: ObjectId) -> None:
        self.inserted_id = inserted_id


class _FakeUpdateResult:
    def __init__(self, matched_count: int, modified_count: int) -> None:
        self.matched_count = matched_count
        self.modified_count = modified_count


class _FakeCursor:
    def __init__(self, docs: list[dict[str, Any]]) -> None:
        self._docs = docs

    def sort(self, field: str, direction: int) -> _FakeCursor:
        self._docs.sort(key=lambda d: d.get(field), reverse=(direction < 0))
        return self

    def limit(self, count: int) -> _FakeCursor:
        self._docs = self._docs[:count]
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        return deepcopy(self._docs[:length] if length is not None else self._docs)


class _FakeCollection:
    def __init__(self, initial: list[dict[str, Any]] | None = None) -> None:
        self.docs: list[dict[str, Any]] = deepcopy(initial or [])

    def find(self, flt: dict[str, Any], session: Any = None) -> _FakeCursor:
        _ = session
        matched = [deepcopy(d) for d in self.docs if _matches_filter(d, flt)]
        return _FakeCursor(matched)

    async def find_one(self, flt: dict[str, Any], session: Any = None) -> dict[str, Any] | None:
        _ = session
        for doc in self.docs:
            if _matches_filter(doc, flt):
                return deepcopy(doc)
        return None

    async def insert_one(self, doc: dict[str, Any], session: Any = None) -> _FakeInsertResult:
        _ = session
        copy_doc = deepcopy(doc)
        oid = copy_doc.get("_id") or ObjectId()
        copy_doc["_id"] = oid
        self.docs.append(copy_doc)
        return _FakeInsertResult(oid)

    async def insert_many(self, docs: list[dict[str, Any]]) -> None:
        for d in docs:
            await self.insert_one(d)

    async def count_documents(self, flt: dict[str, Any]) -> int:
        return sum(1 for d in self.docs if _matches_filter(d, flt))

    async def delete_many(self, flt: dict[str, Any]) -> None:
        self.docs = [d for d in self.docs if not _matches_filter(d, flt)]

    async def update_one(
        self,
        flt: dict[str, Any],
        update: dict[str, Any],
        upsert: bool = False,
        session: Any = None,
    ) -> _FakeUpdateResult:
        _ = session
        for doc in self.docs:
            if _matches_filter(doc, flt):
                _apply_update(doc, update)
                return _FakeUpdateResult(1, 1)
        if upsert and "$setOnInsert" in update:
            new_doc = deepcopy(update["$setOnInsert"])
            oid = new_doc.get("_id") or ObjectId()
            new_doc["_id"] = oid
            self.docs.append(new_doc)
            res = _FakeUpdateResult(0, 1)
            res.upserted_id = oid  # type: ignore[attr-defined]
            return res
        res = _FakeUpdateResult(0, 0)
        res.upserted_id = None  # type: ignore[attr-defined]
        return res

    async def aggregate(self, pipeline: list[dict[str, Any]]) -> _FakeCursor:
        _ = pipeline
        return _FakeCursor([])

    async def find_one_and_update(
        self,
        flt: dict[str, Any],
        update: dict[str, Any],
        return_document: Any = None,
        session: Any = None,
    ) -> dict[str, Any] | None:
        _ = (return_document, session)
        for doc in self.docs:
            if _matches_filter(doc, flt):
                _apply_update(doc, update)
                return deepcopy(doc)
        return None


class _FakeTxnContext:
    def __init__(self, session: _FakeSession) -> None:
        self._session = session

    async def __aenter__(self) -> _FakeTxnContext:
        self._session.txn_started += 1
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if exc_type is None:
            self._session.txn_committed += 1
        else:
            self._session.txn_aborted += 1


class _FakeSession:
    def __init__(self) -> None:
        self.txn_started = 0
        self.txn_committed = 0
        self.txn_aborted = 0

    async def __aenter__(self) -> _FakeSession:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        _ = (exc_type, exc, tb)

    async def start_transaction(self) -> _FakeTxnContext:
        return _FakeTxnContext(self)


class _FakeClient:
    def __init__(self) -> None:
        self.last_session: _FakeSession | None = None

    def start_session(self) -> _FakeSession:
        self.last_session = _FakeSession()
        return self.last_session


class _FakeDb:
    def __init__(
        self,
        machines: list[dict[str, Any]] | None = None,
        bookings: list[dict[str, Any]] | None = None,
        holding_slots: list[dict[str, Any]] | None = None,
    ) -> None:
        self.client = _FakeClient()
        self.machines = _FakeCollection(machines)
        self.bookings = _FakeCollection(bookings)
        self.holding_slots = _FakeCollection(holding_slots)
        self.store_settings = _FakeCollection([prepare_mongo_doc(settings_service.default_store_settings_doc())])
        self.machine_cycle_logs = _FakeCollection([])
        self.users = _FakeCollection([])
        self.maintenance_logs = _FakeCollection([])
        self.audit_logs = _FakeCollection([])
        self._collections: dict[str, _FakeCollection] = {
            TELEMETRY_COLLECTION: _FakeCollection([]),
            CYCLE_LOGS_COLLECTION: self.machine_cycle_logs,
            USERS_COLLECTION: self.users,
            MAINTENANCE_LOGS_COLLECTION: self.maintenance_logs,
            AUDIT_LOGS_COLLECTION: self.audit_logs,
        }

    def __getitem__(self, name: str) -> _FakeCollection:
        return self._collections[name]


class _FakeRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def set(
        self,
        key: str,
        value: str,
        *,
        nx: bool = False,
        ex: int | None = None,
    ) -> bool:
        _ = ex
        if nx and key in self.store:
            return False
        self.store[key] = value
        return True

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def delete(self, key: str) -> int:
        return 1 if self.store.pop(key, None) is not None else 0


def _sample_machine_doc(*, supported_temps: list[str] | None = None) -> dict[str, Any]:
    return prepare_mongo_doc(
        {
            "_id": ObjectId(),
            "code": "W-10A",
            "label": "Washer #1 (10 kg)",
            "machine_type": MachineType.WASHER.value,
            "capacity_kg": 10,
            "status": MachineStatus.AVAILABLE.value,
            "supported_temps": supported_temps
            or [WaterTemperature.COLD.value, WaterTemperature.WARM.value, WaterTemperature.HOT.value],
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
            "updated_at": utc_now(),
        }
    )


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_json_schema_validators_cover_core_collections() -> None:
    assert set(COLLECTION_JSON_SCHEMAS.keys()) == {
        "machines",
        "bookings",
        "holding_slots",
        "store_settings",
        "machine_cycle_logs",
        "users",
        "maintenance_logs",
        "audit_logs",
    }
    assert COLLECTION_JSON_SCHEMAS["maintenance_logs"]["properties"]["cost_thb"]["bsonType"] == "decimal"
    assert "LOCKER_MANUAL_OVERRIDE" in COLLECTION_JSON_SCHEMAS["audit_logs"]["properties"]["action"]["enum"]
    assert COLLECTION_JSON_SCHEMAS["machines"]["properties"]["cycle_count"]["bsonType"] == "int"
    assert (
        COLLECTION_JSON_SCHEMAS["machines"]["properties"]["pricing"]["properties"]["base_price_thb"][
            "bsonType"
        ]
        == "decimal"
    )
    assert COLLECTION_JSON_SCHEMAS["holding_slots"]["properties"]["slot_type"]["enum"] == [
        "BASKET",
        "LOCKER",
    ]
    assert COLLECTION_JSON_SCHEMAS["store_settings"]["properties"]["electricity_rate_mode"]["enum"] == [
        "FLAT",
        "TOU",
    ]
    assert COLLECTION_JSON_SCHEMAS["machine_cycle_logs"]["properties"]["timing_mode"]["enum"] == [
        "DEMO",
        "REALTIME",
    ]
    assert COLLECTION_JSON_SCHEMAS["machine_cycle_logs"]["properties"]["energy_kwh"]["bsonType"] == "decimal"


def test_locker_pin_hashing_and_constant_time_verification() -> None:
    pin = generate_locker_pin()
    assert len(pin) == 4 and pin.isdigit()

    hashed_a = hash_locker_pin(pin)
    hashed_b = hash_locker_pin(pin)
    assert hashed_a != hashed_b  # distinct random salts
    assert pin not in hashed_a
    assert verify_locker_pin(pin, hashed_a) is True
    assert verify_locker_pin("9999" if pin != "9999" else "0000", hashed_a) is False
    assert verify_locker_pin("abcd", hashed_a) is False


@pytest.mark.asyncio
async def test_atomic_booking_redis_ttl_lock_contention_and_rollback() -> None:
    machine = _sample_machine_doc(supported_temps=[WaterTemperature.WARM.value, WaterTemperature.HOT.value])
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])
    redis_fake = _FakeRedis()

    # Unsupported water_temp triggers clean rollback of both MongoDB status and Redis lock
    with pytest.raises(HTTPException) as exc_temp:
        await booking_service.create_booking(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            BookingCreate(
                machine_id=machine_id,
                customer_alias="Alice",
                water_temp=WaterTemperature.COLD,
            ),
            hold_ttl_seconds=300,
        )
    assert exc_temp.value.status_code == 422
    assert db.machines.docs[0]["status"] == MachineStatus.AVAILABLE.value
    assert booking_service.hold_lock_key(machine_id) not in redis_fake.store

    # Valid booking acquires Redis lock and transitions machine to RESERVED
    created = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(
            machine_id=machine_id,
            customer_alias="Alice",
            water_temp=WaterTemperature.WARM,
        ),
        hold_ttl_seconds=300,
    )
    assert created.status == BookingStatus.RESERVED
    assert created.pricing_snapshot.total_thb == Decimal("50.00")
    assert booking_service.hold_lock_key(machine_id) in redis_fake.store
    assert db.machines.docs[0]["status"] == MachineStatus.RESERVED.value

    # Concurrent second customer is rejected immediately with 409 Conflict
    with pytest.raises(HTTPException) as exc_conflict:
        await booking_service.create_booking(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            BookingCreate(
                machine_id=machine_id,
                customer_alias="Bob",
                water_temp=WaterTemperature.WARM,
            ),
            hold_ttl_seconds=300,
        )
    assert exc_conflict.value.status_code == 409

    # Expiring stale hold releases machine back to AVAILABLE and deletes Redis key
    db.bookings.docs[0]["hold_expires_at"] = utc_now() - timedelta(seconds=10)
    sweep = await booking_service.expire_stale_holds(db, redis_fake)  # type: ignore[arg-type]
    assert sweep.expired_count == 1
    assert sweep.released_machine_ids == [machine_id]
    assert db.bookings.docs[0]["status"] == BookingStatus.EXPIRED.value
    assert db.machines.docs[0]["status"] == MachineStatus.AVAILABLE.value
    assert booking_service.hold_lock_key(machine_id) not in redis_fake.store


@pytest.mark.asyncio
async def test_cycle_count_atomic_inc_and_graceful_turnover_transactions() -> None:
    machine = _sample_machine_doc()
    machine_id = str(machine["_id"])
    basket = holding_service.build_holding_slot_doc(
        slot_code="H-01",
        zone="Front Basket Rack",
        slot_type=HoldingSlotType.BASKET,
    )
    basket["_id"] = ObjectId()
    locker = holding_service.build_holding_slot_doc(
        slot_code="L-01",
        zone="Smart Locker Wall",
        slot_type=HoldingSlotType.LOCKER,
    )
    locker["_id"] = ObjectId()

    db = _FakeDb(machines=[machine], holding_slots=[basket, locker])
    redis_fake = _FakeRedis()

    # 1) Create booking -> CHECKED_IN -> RUNNING -> WASH_COMPLETED (increments cycle_count 42 -> 43)
    booking = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(machine_id=machine_id, customer_alias="Mint", water_temp=WaterTemperature.HOT),
    )
    await booking_service.transition_booking_status(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        booking.id,
        BookingTransitionRequest(target_status=BookingStatus.CHECKED_IN),
    )
    assert booking_service.hold_lock_key(machine_id) not in redis_fake.store

    await booking_service.transition_booking_status(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        booking.id,
        BookingTransitionRequest(target_status=BookingStatus.RUNNING),
    )
    done = await booking_service.transition_booking_status(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        booking.id,
        BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED),
    )
    assert done.wash_completed_at is not None
    assert db.machines.docs[0]["cycle_count"] == 43
    assert len(db.machine_cycle_logs.docs) == 1
    assert db.machine_cycle_logs.docs[0]["cycle_number"] == 43
    assert db.machine_cycle_logs.docs[0]["source"] == "BOOKING"

    # 2) Move to LOCKER via multi-document transaction -> frees machine + issues one-time 4-digit PIN
    assign_res = await holding_service.assign_booking_to_holding_slot(
        db,  # type: ignore[arg-type]
        HoldingSlotAssignRequest(booking_id=booking.id, slot_code="L-01"),
    )
    assert db.client.last_session is not None
    assert db.client.last_session.txn_committed == 1
    assert assign_res.machine_released is True
    assert assign_res.one_time_pin is not None and len(assign_res.one_time_pin) == 4
    assert db.machines.docs[0]["status"] == MachineStatus.AVAILABLE.value
    assert db.bookings.docs[0]["status"] == BookingStatus.MOVED_TO_HOLDING.value
    assert "pin_hash" not in json.loads(assign_res.slot.model_dump_json())

    # Wrong PIN is rejected with 403
    wrong_pin = "0000" if assign_res.one_time_pin != "0000" else "9999"
    with pytest.raises(HTTPException) as exc_pin:
        await holding_service.release_holding_slot(
            db,  # type: ignore[arg-type]
            "L-01",
            HoldingSlotReleaseRequest(pin=wrong_pin),
        )
    assert exc_pin.value.status_code == 403
    assert db.client.last_session.txn_aborted == 1

    # Correct PIN unlocks locker and completes booking
    release_res = await holding_service.release_holding_slot(
        db,  # type: ignore[arg-type]
        "L-01",
        HoldingSlotReleaseRequest(pin=assign_res.one_time_pin),
    )
    assert release_res.slot.status == HoldingSlotStatus.EMPTY
    assert release_res.slot.has_pin is False
    assert release_res.completed_booking_id == booking.id
    assert db.bookings.docs[0]["status"] == BookingStatus.COMPLETED.value
    assert db.bookings.docs[0]["picked_up_at"] is not None

    # 3) Second cycle moved to default BASKET (no PIN required) + released directly
    booking2 = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(machine_id=machine_id, customer_alias="Beam", water_temp=WaterTemperature.COLD),
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking2.id, BookingTransitionRequest(target_status=BookingStatus.CHECKED_IN)  # type: ignore[arg-type]
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking2.id, BookingTransitionRequest(target_status=BookingStatus.RUNNING)  # type: ignore[arg-type]
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking2.id, BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED)  # type: ignore[arg-type]
    )
    assert db.machines.docs[0]["cycle_count"] == 44

    basket_assign = await holding_service.assign_booking_to_holding_slot(
        db,  # type: ignore[arg-type]
        HoldingSlotAssignRequest(booking_id=booking2.id, slot_code="H-01"),
    )
    assert basket_assign.one_time_pin is None
    assert "pin_hash" not in db.holding_slots.docs[0]

    basket_release = await holding_service.release_holding_slot(
        db,  # type: ignore[arg-type]
        "H-01",
        HoldingSlotReleaseRequest(),
    )
    assert basket_release.slot.status == HoldingSlotStatus.EMPTY
    assert basket_release.completed_booking_id == booking2.id


@pytest.mark.asyncio
async def test_scheduled_booking_separate_pickup_and_overlap_prevention() -> None:
    """Verify scheduled advance bookings, separate pickup times, overlap 409 guard, and check-in claim."""
    machine = _sample_machine_doc()
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])
    redis_fake = _FakeRedis()

    now = utc_now()
    slot1_start = now + timedelta(hours=2)
    slot1_pickup = now + timedelta(hours=4)

    # 1) Create scheduled booking with separate pickup (>15m after wash end -> auto_hold_after_wash=True)
    scheduled_1 = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(
            machine_id=machine_id,
            customer_alias="NongView",
            water_temp=WaterTemperature.WARM,
            booking_mode=BookingMode.SCHEDULED,
            wash_start_at=slot1_start,
            pickup_scheduled_at=slot1_pickup,
        ),
    )
    assert scheduled_1.booking_mode == BookingMode.SCHEDULED
    assert scheduled_1.wash_start_at == slot1_start
    assert scheduled_1.wash_end_at == slot1_start + timedelta(minutes=30)
    assert scheduled_1.pickup_scheduled_at == slot1_pickup
    assert scheduled_1.auto_hold_after_wash is True
    # Physical machine remains AVAILABLE until the scheduled customer actually checks in
    assert db.machines.docs[0]["status"] == MachineStatus.AVAILABLE.value
    assert db.client.last_session is not None
    assert db.client.last_session.txn_committed == 1
    assert booking_service.schedule_lock_key(machine_id) not in redis_fake.store

    # 2) Overlapping booking (+2h15m overlaps +2h00m..+2h30m) -> 409 Conflict
    with pytest.raises(HTTPException) as overlap_exc:
        await booking_service.create_booking(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            BookingCreate(
                machine_id=machine_id,
                customer_alias="OverlapUser",
                water_temp=WaterTemperature.COLD,
                booking_mode=BookingMode.SCHEDULED,
                wash_start_at=now + timedelta(hours=2, minutes=15),
            ),
        )
    assert overlap_exc.value.status_code == 409
    assert db.client.last_session.txn_aborted == 1

    # 3) Too close within 5-minute turnover buffer (+2h32m) -> 409 Conflict
    with pytest.raises(HTTPException) as buffer_exc:
        await booking_service.create_booking(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            BookingCreate(
                machine_id=machine_id,
                customer_alias="BufferUser",
                water_temp=WaterTemperature.COLD,
                booking_mode=BookingMode.SCHEDULED,
                wash_start_at=now + timedelta(hours=2, minutes=32),
            ),
        )
    assert buffer_exc.value.status_code == 409

    # 4) Non-overlapping slot (+2h40m, immediate pickup) -> succeeds & schedule returns 2 sorted slots
    slot2_start = now + timedelta(hours=2, minutes=40)
    scheduled_2 = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(
            machine_id=machine_id,
            customer_alias="LaterUser",
            water_temp=WaterTemperature.COLD,
            booking_mode=BookingMode.SCHEDULED,
            wash_start_at=slot2_start,
            pickup_scheduled_at=slot2_start + timedelta(minutes=30),
        ),
    )
    assert scheduled_2.auto_hold_after_wash is False

    slots = await booking_service.list_machine_schedule(db, redis_fake, machine_id)  # type: ignore[arg-type]
    assert len(slots) == 2
    assert slots[0].booking_code == scheduled_1.booking_code
    assert slots[1].booking_code == scheduled_2.booking_code

    # 5) Pickup earlier than wash_end_at -> 422 Unprocessable Entity
    with pytest.raises(HTTPException) as early_pickup_exc:
        await booking_service.create_booking(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            BookingCreate(
                machine_id=machine_id,
                customer_alias="EarlyPickup",
                water_temp=WaterTemperature.COLD,
                booking_mode=BookingMode.SCHEDULED,
                wash_start_at=now + timedelta(hours=5),
                pickup_scheduled_at=now + timedelta(hours=5, minutes=10),
            ),
        )
    assert early_pickup_exc.value.status_code == 422

    # 6) Imminent scheduled slot (+15m) blocks IMMEDIATE booking & rolls back machine + Redis cleanly
    imminent = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(
            machine_id=machine_id,
            customer_alias="SoonUser",
            water_temp=WaterTemperature.COLD,
            booking_mode=BookingMode.SCHEDULED,
            wash_start_at=now + timedelta(minutes=15),
        ),
    )
    with pytest.raises(HTTPException) as imm_conflict:
        await booking_service.create_booking(
            db,  # type: ignore[arg-type]
            redis_fake,  # type: ignore[arg-type]
            BookingCreate(
                machine_id=machine_id,
                customer_alias="WalkInUser",
                water_temp=WaterTemperature.COLD,
                booking_mode=BookingMode.IMMEDIATE,
            ),
        )
    assert imm_conflict.value.status_code == 409
    assert db.machines.docs[0]["status"] == MachineStatus.AVAILABLE.value
    assert booking_service.hold_lock_key(machine_id) not in redis_fake.store

    # 7) Checking in on a SCHEDULED booking atomically claims the AVAILABLE machine
    checked_in = await booking_service.transition_booking_status(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        imminent.id,
        BookingTransitionRequest(target_status=BookingStatus.CHECKED_IN),
    )
    assert checked_in.status == BookingStatus.CHECKED_IN
    assert db.machines.docs[0]["status"] == MachineStatus.RESERVED.value
    assert str(db.machines.docs[0]["current_booking_id"]) == imminent.id


@pytest.mark.asyncio
async def test_maintenance_reset_preserves_lifetime_cycles_and_logs_history() -> None:
    """Verify maintenance ACID transaction, Decimal128 cost storage, baseline reset, and RUNNING guard."""
    # Reject binary float for maintenance cost
    with pytest.raises(ValidationError):
        MaintenanceRecordCreate(cost_thb=150.5)  # type: ignore[arg-type]

    machine = _sample_machine_doc()
    machine["cycle_count"] = 195
    machine["status"] = MachineStatus.MAINTENANCE.value
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])

    # 1) Log drum cleaning with counter reset + restore AVAILABLE
    res1 = await maintenance_service.record_machine_maintenance(
        db,  # type: ignore[arg-type]
        machine_id,
        MaintenanceRecordCreate(
            maintenance_type=MaintenanceType.DRUM_CLEAN,
            performed_by="ช่างเอก",
            notes="ล้างถังด้วยน้ำยาฆ่าเชื้อและทำความสะอาดท่อเดรน",
            cost_thb=Decimal("150.00"),
            reset_cycle_counter=True,
            restore_available=True,
        ),
    )
    assert res1.machine.cycle_count == 195  # lifetime preserved
    assert res1.machine.last_maintained_cycle_count == 195
    assert res1.machine.cycles_since_maintenance == 0
    assert res1.machine.status == MachineStatus.AVAILABLE
    assert res1.machine.last_maintained_at is not None
    assert res1.log.cycles_at_maintenance == 195
    assert res1.log.cycles_since_previous == 195
    assert res1.log.counter_reset is True
    assert res1.log.cost_thb == Decimal("150.00")
    assert isinstance(db.maintenance_logs.docs[0]["cost_thb"], Decimal128)
    assert db.client.last_session is not None
    assert db.client.last_session.txn_committed == 1

    # 2) After 12 new cycles, inspection without resetting counter keeps baseline at 195
    db.machines.docs[0]["cycle_count"] = 207
    res2 = await maintenance_service.record_machine_maintenance(
        db,  # type: ignore[arg-type]
        machine_id,
        MaintenanceRecordCreate(
            maintenance_type=MaintenanceType.BELT_CHECK,
            performed_by="เจ้าของร้าน",
            notes="ตรวจเช็กความตึงสายพาน ปกติดี",
            cost_thb=Decimal("0.00"),
            reset_cycle_counter=False,
        ),
    )
    assert res2.machine.cycle_count == 207
    assert res2.machine.last_maintained_cycle_count == 195
    assert res2.machine.cycles_since_maintenance == 12
    assert res2.log.cycles_since_previous == 12
    assert res2.log.counter_reset is False

    # 3) Reject logging maintenance while machine is RUNNING (409 Conflict)
    db.machines.docs[0]["status"] = MachineStatus.RUNNING.value
    with pytest.raises(HTTPException) as running_exc:
        await maintenance_service.record_machine_maintenance(
            db,  # type: ignore[arg-type]
            machine_id,
            MaintenanceRecordCreate(maintenance_type=MaintenanceType.FILTER_CLEAN),
        )
    assert running_exc.value.status_code == 409
    assert db.client.last_session.txn_aborted == 1

    # 4) Listing logs returns newest-first history
    logs = await maintenance_service.list_maintenance_logs(
        db,  # type: ignore[arg-type]
        machine_id=machine_id,
    )
    assert len(logs) == 2
    assert logs[0].maintenance_type == MaintenanceType.BELT_CHECK
    assert logs[1].maintenance_type == MaintenanceType.DRUM_CLEAN


@pytest.mark.asyncio
async def test_audit_trail_captures_manual_override_tariff_change_and_maintenance() -> None:
    """Verify Audit Trail records tariff mode changes, locker manual overrides, and maintenance logs."""
    machine = _sample_machine_doc()
    machine_id = str(machine["_id"])
    locker = prepare_mongo_doc(
        holding_service.build_holding_slot_doc(
            slot_code="L-01",
            zone="Smart Locker",
            slot_type=HoldingSlotType.LOCKER,
        )
    )
    locker["_id"] = ObjectId()
    db = _FakeDb(machines=[machine], holding_slots=[locker])
    redis_fake = _FakeRedis()

    # 1) Tariff change FLAT -> TOU records TARIFF_SETTINGS_UPDATED (MEDIUM) with diff
    await settings_service.update_store_settings(
        db,  # type: ignore[arg-type]
        StoreSettingsUpdate(
            electricity_rate_mode=ElectricityRateMode.TOU,
            flat_rate_per_kwh_thb=Decimal("4.8000"),
        ),
    )
    # Re-saving identical values must NOT emit a duplicate audit record
    await settings_service.update_store_settings(
        db,  # type: ignore[arg-type]
        StoreSettingsUpdate(
            electricity_rate_mode=ElectricityRateMode.TOU,
            flat_rate_per_kwh_thb=Decimal("4.8000"),
        ),
    )
    tariff_logs = await audit_service.list_audit_logs(
        db,  # type: ignore[arg-type]
        action=AuditAction.TARIFF_SETTINGS_UPDATED,
    )
    assert len(tariff_logs) == 1
    assert tariff_logs[0].severity == AuditSeverity.MEDIUM
    assert tariff_logs[0].changes["electricity_rate_mode"] == "FLAT -> TOU"
    assert tariff_logs[0].changes["flat_rate_per_kwh_thb"] == "4.5000 -> 4.8000"

    # 2) Move a completed wash to LOCKER, then unlock with owner manual_override=True -> HIGH severity audit
    booking = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(machine_id=machine_id, customer_alias="Mint", water_temp=WaterTemperature.COLD),
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking.id, BookingTransitionRequest(target_status=BookingStatus.CHECKED_IN)  # type: ignore[arg-type]
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking.id, BookingTransitionRequest(target_status=BookingStatus.RUNNING)  # type: ignore[arg-type]
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking.id, BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED)  # type: ignore[arg-type]
    )
    await holding_service.assign_booking_to_holding_slot(
        db,  # type: ignore[arg-type]
        HoldingSlotAssignRequest(booking_id=booking.id, slot_code="L-01"),
    )
    release_res = await holding_service.release_holding_slot(
        db,  # type: ignore[arg-type]
        "L-01",
        HoldingSlotReleaseRequest(manual_override=True),
    )
    assert release_res.released_via_override is True

    override_logs = await audit_service.list_audit_logs(
        db,  # type: ignore[arg-type]
        action=AuditAction.LOCKER_MANUAL_OVERRIDE,
    )
    assert len(override_logs) == 1
    assert override_logs[0].severity == AuditSeverity.HIGH
    assert override_logs[0].target_id == "L-01"
    assert override_logs[0].changes["manual_override"] is True

    # 3) Recording maintenance also appends a MAINTENANCE_RECORDED (INFO) entry inside the same transaction
    await maintenance_service.record_machine_maintenance(
        db,  # type: ignore[arg-type]
        machine_id,
        MaintenanceRecordCreate(
            maintenance_type=MaintenanceType.DRUM_CLEAN,
            performed_by="เจ้าของร้าน",
            cost_thb=Decimal("100.00"),
        ),
    )

    all_logs = await audit_service.list_audit_logs(db)  # type: ignore[arg-type]
    assert len(all_logs) == 3
    assert all_logs[0].action == AuditAction.MAINTENANCE_RECORDED
    assert all_logs[1].action == AuditAction.LOCKER_MANUAL_OVERRIDE
    assert all_logs[2].action == AuditAction.TARIFF_SETTINGS_UPDATED

    # Cancelling a different future SCHEDULED booking must NOT release the claimed machine
    await booking_service.transition_booking_status(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        scheduled_2.id,
        BookingTransitionRequest(target_status=BookingStatus.CANCELLED),
    )
    assert db.machines.docs[0]["status"] == MachineStatus.RESERVED.value
    assert str(db.machines.docs[0]["current_booking_id"]) == imminent.id


@pytest.mark.asyncio
async def test_maintenance_reset_preserves_lifetime_cycles_and_logs_history() -> None:
    """Verify maintenance ACID transaction, Decimal128 cost storage, baseline reset, and RUNNING guard."""
    # Reject binary float for maintenance cost
    with pytest.raises(ValidationError):
        MaintenanceRecordCreate(cost_thb=150.5)  # type: ignore[arg-type]

    machine = _sample_machine_doc()
    machine["cycle_count"] = 195
    machine["status"] = MachineStatus.MAINTENANCE.value
    machine_id = str(machine["_id"])
    db = _FakeDb(machines=[machine])

    # 1) Log drum cleaning with counter reset + restore AVAILABLE
    res1 = await maintenance_service.record_machine_maintenance(
        db,  # type: ignore[arg-type]
        machine_id,
        MaintenanceRecordCreate(
            maintenance_type=MaintenanceType.DRUM_CLEAN,
            performed_by="ช่างเอก",
            notes="ล้างถังด้วยน้ำยาฆ่าเชื้อและทำความสะอาดท่อเดรน",
            cost_thb=Decimal("150.00"),
            reset_cycle_counter=True,
            restore_available=True,
        ),
    )
    assert res1.machine.cycle_count == 195  # lifetime preserved
    assert res1.machine.last_maintained_cycle_count == 195
    assert res1.machine.cycles_since_maintenance == 0
    assert res1.machine.status == MachineStatus.AVAILABLE
    assert res1.machine.last_maintained_at is not None
    assert res1.log.cycles_at_maintenance == 195
    assert res1.log.cycles_since_previous == 195
    assert res1.log.counter_reset is True
    assert res1.log.cost_thb == Decimal("150.00")
    assert isinstance(db.maintenance_logs.docs[0]["cost_thb"], Decimal128)
    assert db.client.last_session is not None
    assert db.client.last_session.txn_committed == 1

    # 2) After 12 new cycles, inspection without resetting counter keeps baseline at 195
    db.machines.docs[0]["cycle_count"] = 207
    res2 = await maintenance_service.record_machine_maintenance(
        db,  # type: ignore[arg-type]
        machine_id,
        MaintenanceRecordCreate(
            maintenance_type=MaintenanceType.BELT_CHECK,
            performed_by="เจ้าของร้าน",
            notes="ตรวจเช็กความตึงสายพาน ปกติดี",
            cost_thb=Decimal("0.00"),
            reset_cycle_counter=False,
        ),
    )
    assert res2.machine.cycle_count == 207
    assert res2.machine.last_maintained_cycle_count == 195
    assert res2.machine.cycles_since_maintenance == 12
    assert res2.log.cycles_since_previous == 12
    assert res2.log.counter_reset is False

    # 3) Reject logging maintenance while machine is RUNNING (409 Conflict)
    db.machines.docs[0]["status"] = MachineStatus.RUNNING.value
    with pytest.raises(HTTPException) as running_exc:
        await maintenance_service.record_machine_maintenance(
            db,  # type: ignore[arg-type]
            machine_id,
            MaintenanceRecordCreate(maintenance_type=MaintenanceType.FILTER_CLEAN),
        )
    assert running_exc.value.status_code == 409
    assert db.client.last_session.txn_aborted == 1

    # 4) Listing logs returns newest-first history
    logs = await maintenance_service.list_maintenance_logs(
        db,  # type: ignore[arg-type]
        machine_id=machine_id,
    )
    assert len(logs) == 2
    assert logs[0].maintenance_type == MaintenanceType.BELT_CHECK
    assert logs[1].maintenance_type == MaintenanceType.DRUM_CLEAN


@pytest.mark.asyncio
async def test_audit_trail_captures_manual_override_tariff_change_and_maintenance() -> None:
    """Verify Audit Trail records tariff mode changes, locker manual overrides, and maintenance logs."""
    machine = _sample_machine_doc()
    machine_id = str(machine["_id"])
    locker = prepare_mongo_doc(
        holding_service.build_holding_slot_doc(
            slot_code="L-01",
            zone="Smart Locker",
            slot_type=HoldingSlotType.LOCKER,
        )
    )
    locker["_id"] = ObjectId()
    db = _FakeDb(machines=[machine], holding_slots=[locker])
    redis_fake = _FakeRedis()

    # 1) Tariff change FLAT -> TOU records TARIFF_SETTINGS_UPDATED (MEDIUM) with diff
    await settings_service.update_store_settings(
        db,  # type: ignore[arg-type]
        StoreSettingsUpdate(
            electricity_rate_mode=ElectricityRateMode.TOU,
            flat_rate_per_kwh_thb=Decimal("4.8000"),
        ),
    )
    # Re-saving identical values must NOT emit a duplicate audit record
    await settings_service.update_store_settings(
        db,  # type: ignore[arg-type]
        StoreSettingsUpdate(
            electricity_rate_mode=ElectricityRateMode.TOU,
            flat_rate_per_kwh_thb=Decimal("4.8000"),
        ),
    )
    tariff_logs = await audit_service.list_audit_logs(
        db,  # type: ignore[arg-type]
        action=AuditAction.TARIFF_SETTINGS_UPDATED,
    )
    assert len(tariff_logs) == 1
    assert tariff_logs[0].severity == AuditSeverity.MEDIUM
    assert tariff_logs[0].changes["electricity_rate_mode"] == "FLAT -> TOU"
    assert tariff_logs[0].changes["flat_rate_per_kwh_thb"] == "4.5000 -> 4.8000"

    # 2) Move a completed wash to LOCKER, then unlock with owner manual_override=True -> HIGH severity audit
    booking = await booking_service.create_booking(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        BookingCreate(machine_id=machine_id, customer_alias="Mint", water_temp=WaterTemperature.COLD),
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking.id, BookingTransitionRequest(target_status=BookingStatus.CHECKED_IN)  # type: ignore[arg-type]
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking.id, BookingTransitionRequest(target_status=BookingStatus.RUNNING)  # type: ignore[arg-type]
    )
    await booking_service.transition_booking_status(
        db, redis_fake, booking.id, BookingTransitionRequest(target_status=BookingStatus.WASH_COMPLETED)  # type: ignore[arg-type]
    )
    await holding_service.assign_booking_to_holding_slot(
        db,  # type: ignore[arg-type]
        HoldingSlotAssignRequest(booking_id=booking.id, slot_code="L-01"),
    )
    release_res = await holding_service.release_holding_slot(
        db,  # type: ignore[arg-type]
        "L-01",
        HoldingSlotReleaseRequest(manual_override=True),
    )
    assert release_res.released_via_override is True

    override_logs = await audit_service.list_audit_logs(
        db,  # type: ignore[arg-type]
        action=AuditAction.LOCKER_MANUAL_OVERRIDE,
    )
    assert len(override_logs) == 1
    assert override_logs[0].severity == AuditSeverity.HIGH
    assert override_logs[0].target_id == "L-01"
    assert override_logs[0].changes["manual_override"] is True

    # 3) Recording maintenance also appends a MAINTENANCE_RECORDED (INFO) entry inside the same transaction
    await maintenance_service.record_machine_maintenance(
        db,  # type: ignore[arg-type]
        machine_id,
        MaintenanceRecordCreate(
            maintenance_type=MaintenanceType.DRUM_CLEAN,
            performed_by="เจ้าของร้าน",
            cost_thb=Decimal("100.00"),
        ),
    )

    all_logs = await audit_service.list_audit_logs(db)  # type: ignore[arg-type]
    assert len(all_logs) == 3
    assert all_logs[0].action == AuditAction.MAINTENANCE_RECORDED
    assert all_logs[1].action == AuditAction.LOCKER_MANUAL_OVERRIDE
    assert all_logs[2].action == AuditAction.TARIFF_SETTINGS_UPDATED
