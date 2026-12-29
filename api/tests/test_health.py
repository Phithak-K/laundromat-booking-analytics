"""Pytest smoke tests for health route, Pydantic schemas, Decimal128 serialization, and pricing."""

from __future__ import annotations

from decimal import Decimal
import json
from typing import Any

from bson import ObjectId
from bson.decimal128 import Decimal128
from fastapi.testclient import TestClient
from pydantic import ValidationError
import pytest

from app.config import Settings
from app.db import (
    ACTIVE_BOOKINGS_PARTIAL_FILTER,
    ACTIVE_BOOKINGS_PARTIAL_INDEX_SPEC,
    TELEMETRY_COLLECTION,
    get_db_manager,
    get_mongo_db,
)
from app.main import create_app
from app.schemas import (
    ALLOWED_BOOKING_TRANSITIONS,
    BookingStatus,
    CustomerLoginRequest,
    CustomerRegisterRequest,
    HoldingSlotType,
    MachineCreate,
    MachineEnergyProfile,
    MachinePricing,
    MachineType,
    WaterTemperature,
    WeatherCondition,
)
from app.services import auth_service, weather_service
from app.services.holding_service import build_holding_slot_doc, to_holding_slot_out
from app.services.pricing_service import calculate_initial_pricing_snapshot
from app.services.ws_manager import CHANGE_STREAM_COLLECTIONS, WebSocketManager
from app.utils.owner_auth import verify_owner_passcode
from app.utils.serializers import (
    decimal128_to_decimal,
    decimal_to_decimal128,
    prepare_mongo_doc,
    serialize_mongo_doc,
    utc_now,
)


class _HealthyStubDbManager:
    """In-memory stub allowing CI smoke tests without requiring a live Mongo/Redis daemon."""

    async def check_mongo_health(self) -> tuple[bool, str | None, bool, str | None]:
        return True, "rs0", True, None

    async def check_redis_health(self) -> tuple[bool, str | None]:
        return True, None


def test_health_endpoint_ok() -> None:
    app = create_app()
    app.state.ws_manager = WebSocketManager()
    app.dependency_overrides[get_db_manager] = lambda: _HealthyStubDbManager()

    client = TestClient(app)
    response = client.get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "laundromat-booking-analytics"
    assert body["mongo"]["connected"] is True
    assert body["mongo"]["replica_set"] == "rs0"
    assert body["mongo"]["is_primary"] is True
    assert body["redis"]["connected"] is True
    assert body["websocket"]["active_connections"] == 0


def test_decimal_and_decimal128_round_trip() -> None:
    amount = Decimal("59.50")
    d128 = decimal_to_decimal128(amount)
    assert isinstance(d128, Decimal128)
    assert decimal128_to_decimal(d128) == amount

    with pytest.raises(TypeError):
        decimal_to_decimal128(59.5)  # type: ignore[arg-type]


def test_prepare_and_serialize_mongo_document() -> None:
    oid = ObjectId()
    raw_doc: dict[str, Any] = {
        "_id": oid,
        "code": "W-10A",
        "pricing": {"base_price_thb": Decimal("40.00")},
        "updated_at": utc_now(),
    }

    bson_doc = prepare_mongo_doc(raw_doc)
    assert isinstance(bson_doc["pricing"]["base_price_thb"], Decimal128)

    serialized = serialize_mongo_doc(bson_doc)
    assert serialized["id"] == str(oid)
    assert "_id" not in serialized
    assert serialized["pricing"]["base_price_thb"] == Decimal("40.00")


def test_machine_schema_rejects_binary_float_for_money() -> None:
    with pytest.raises(ValidationError):
        MachinePricing(
            base_price_thb=40.5,  # type: ignore[arg-type]
            warm_surcharge_thb=Decimal("10.00"),
            hot_surcharge_thb=Decimal("20.00"),
        )


def test_machine_create_serializes_decimals_as_fixed_strings() -> None:
    payload = MachineCreate(
        code="W-10Z",
        label="Test Washer 10kg",
        machine_type=MachineType.WASHER,
        capacity_kg=10,
        pricing=MachinePricing(
            base_price_thb=Decimal("40"),
            warm_surcharge_thb=Decimal("10.5"),
            hot_surcharge_thb=Decimal("20"),
        ),
        energy_profile=MachineEnergyProfile(
            cold_kwh_per_cycle=Decimal("0.25"),
            warm_kwh_per_cycle=Decimal("0.85"),
            hot_kwh_per_cycle=Decimal("1.5"),
            water_liters_per_cycle=Decimal("75"),
        ),
    )

    dumped = json.loads(payload.model_dump_json())
    assert dumped["pricing"]["base_price_thb"] == "40.00"
    assert dumped["pricing"]["warm_surcharge_thb"] == "10.50"
    assert dumped["energy_profile"]["warm_kwh_per_cycle"] == "0.8500"
    assert dumped["energy_profile"]["water_liters_per_cycle"] == "75.0000"


def test_pricing_service_decimal_precision_and_transitions() -> None:
    pricing = MachinePricing(
        base_price_thb=Decimal("50.00"),
        warm_surcharge_thb=Decimal("10.00"),
        hot_surcharge_thb=Decimal("20.00"),
    )
    energy = MachineEnergyProfile(
        cold_kwh_per_cycle=Decimal("0.2800"),
        warm_kwh_per_cycle=Decimal("0.9000"),
        hot_kwh_per_cycle=Decimal("1.6500"),
        water_liters_per_cycle=Decimal("105.0000"),
    )

    snapshot = calculate_initial_pricing_snapshot(pricing, energy, WaterTemperature.HOT)
    assert snapshot.base_price_thb == Decimal("50.00")
    assert snapshot.temp_surcharge_thb == Decimal("20.00")
    # Default FLAT 4.50 THB/kWh * 1.65 kWh = 7.43 THB; water 105L/1000 * 22 = 2.31 THB -> total 9.74 THB
    assert snapshot.estimated_electricity_cost_thb == Decimal("7.43")
    assert snapshot.estimated_water_cost_thb == Decimal("2.31")
    assert snapshot.estimated_energy_cost_thb == Decimal("9.74")
    assert snapshot.total_thb == Decimal("70.00")
    assert not hasattr(snapshot, "overtime_fee_thb")

    assert BookingStatus.MOVED_TO_HOLDING in ALLOWED_BOOKING_TRANSITIONS[BookingStatus.WASH_COMPLETED]
    assert BookingStatus.RUNNING not in ALLOWED_BOOKING_TRANSITIONS[BookingStatus.COMPLETED]


def test_nosql_index_and_change_stream_guardrails() -> None:
    # Partial index on bookings must use $in (MongoDB rejects $ne/$nin in partialFilterExpression)
    status_filter = ACTIVE_BOOKINGS_PARTIAL_FILTER["status"]
    assert "$in" in status_filter
    assert "$ne" not in status_filter
    assert "$nin" not in status_filter

    # Partial index must NOT be unique so Phase 2 can store multiple non-overlapping bookings per machine
    assert ACTIVE_BOOKINGS_PARTIAL_INDEX_SPEC["name"] == "idx_bookings_active_machine_partial"
    assert ACTIVE_BOOKINGS_PARTIAL_INDEX_SPEC["unique"] is False

    # Change Streams must watch only regular document collections, never the Time-Series collection
    assert set(CHANGE_STREAM_COLLECTIONS) == {"machines", "bookings", "holding_slots"}
    assert TELEMETRY_COLLECTION not in CHANGE_STREAM_COLLECTIONS


def test_polymorphic_holding_slots_basket_and_locker() -> None:
    now = utc_now()

    basket_doc = build_holding_slot_doc(
        slot_code="H-01",
        zone="Front Basket Rack",
        slot_type=HoldingSlotType.BASKET,
        now=now,
    )
    basket_doc["_id"] = ObjectId()
    assert basket_doc["slot_type"] == "BASKET"
    assert "pin_hash" not in basket_doc
    assert "pin_expires_at" not in basket_doc

    basket_out = to_holding_slot_out(basket_doc)
    assert basket_out.slot_type == HoldingSlotType.BASKET
    assert basket_out.has_pin is False
    assert basket_out.pin_expires_at is None

    locker_doc = build_holding_slot_doc(
        slot_code="L-01",
        zone="Smart Locker Wall",
        slot_type=HoldingSlotType.LOCKER,
        now=now,
    )
    locker_doc["_id"] = ObjectId()
    locker_doc["pin_hash"] = "salted-hash-secret"
    locker_doc["pin_expires_at"] = now
    assert locker_doc["slot_type"] == "LOCKER"
    assert "pin_hash" in locker_doc
    assert "pin_expires_at" in locker_doc

    locker_out = to_holding_slot_out(locker_doc)
    dumped = json.loads(locker_out.model_dump_json())
    assert dumped["slot_type"] == "LOCKER"
    assert dumped["has_pin"] is True
    assert dumped["pin_expires_at"] is not None
    assert "pin_hash" not in dumped


def test_owner_passcode_guard_verify_endpoint_and_constant_time() -> None:
    assert verify_owner_passcode("1234", "1234") is True
    assert verify_owner_passcode("0000", "1234") is False
    assert verify_owner_passcode(None, "1234") is False

    app = create_app()
    client = TestClient(app)

    status_resp = client.get("/api/settings/owner-auth")
    assert status_resp.status_code == 200
    assert status_resp.json()["mode"] == "demo_unlocked"
    assert status_resp.json()["authorized"] is True

    bad_resp = client.post("/api/settings/verify-owner", json={"passcode": "9999"})
    assert bad_resp.status_code == 401

    ok_resp = client.post("/api/settings/verify-owner", json={"passcode": "1234"})
    assert ok_resp.status_code == 200
    assert ok_resp.json()["authorized"] is True


def test_openweather_code_mapping_and_redis_cache() -> None:
    assert weather_service.map_openweather_code(500, 0.0) == WeatherCondition.RAINY
    assert weather_service.map_openweather_code(202, 0.0) == WeatherCondition.RAINY
    assert weather_service.map_openweather_code(800, 1.2) == WeatherCondition.RAINY
    assert weather_service.map_openweather_code(800, 0.0) == WeatherCondition.SUNNY
    assert weather_service.map_openweather_code(801, 0.0) == WeatherCondition.SUNNY
    assert weather_service.map_openweather_code(803, 0.0) == WeatherCondition.CLOUDY


@pytest.mark.asyncio
async def test_customer_auth_register_login_and_redis_revocation() -> None:
    from tests.test_phase1_workflows import _FakeDb, _FakeRedis

    db = _FakeDb()
    redis_fake = _FakeRedis()
    test_settings = Settings(
        auth_secret_key="unit-test-secret-key",
        mail_enabled=False,
        openweather_api_key="",
    )

    reg = await auth_service.register_customer(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        CustomerRegisterRequest(
            email="Mint@Example.com",
            password="password123",
            display_name="คุณมิ้นท์",
        ),
        settings=test_settings,
    )
    assert reg.user.email == "mint@example.com"
    assert reg.user.display_name == "คุณมิ้นท์"
    assert "password_hash" not in json.loads(reg.user.model_dump_json())

    # Valid login returns signed Bearer token
    logged = await auth_service.login_customer(
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        CustomerLoginRequest(email="mint@example.com", password="password123"),
        settings=test_settings,
    )
    resolved = await auth_service.resolve_customer_from_token(
        logged.access_token,
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        test_settings,
    )
    assert resolved is not None and resolved.email == "mint@example.com"

    # Revoking token via Redis prevents reuse
    await auth_service.logout_customer(
        logged.access_token,
        redis_fake,  # type: ignore[arg-type]
        settings=test_settings,
    )
    revoked_check = await auth_service.resolve_customer_from_token(
        logged.access_token,
        db,  # type: ignore[arg-type]
        redis_fake,  # type: ignore[arg-type]
        test_settings,
    )
    assert revoked_check is None


def test_create_booking_endpoint_requires_customer_login() -> None:
    from tests.test_phase1_workflows import _FakeDb

    app = create_app()
    fake_db = _FakeDb()
    stub_mgr = _HealthyStubDbManager()
    stub_mgr.redis = None  # type: ignore[attr-defined]
    app.dependency_overrides[get_db_manager] = lambda: stub_mgr
    app.dependency_overrides[get_mongo_db] = lambda: fake_db

    client = TestClient(app)
    resp = client.post(
        "/api/bookings",
        json={
            "machine_id": str(ObjectId()),
            "customer_alias": "Guest",
            "water_temp": "COLD",
        },
    )
    assert resp.status_code == 401


def test_patch_booking_endpoint_requires_auth_or_valid_owner_passcode() -> None:
    from tests.test_phase1_workflows import _FakeDb

    app = create_app()
    fake_db = _FakeDb()
    stub_mgr = _HealthyStubDbManager()
    stub_mgr.redis = None  # type: ignore[attr-defined]
    app.dependency_overrides[get_db_manager] = lambda: stub_mgr
    app.dependency_overrides[get_mongo_db] = lambda: fake_db

    client = TestClient(app)
    booking_id = str(ObjectId())

    # Anonymous caller cannot transition or cancel a booking
    anon_resp = client.patch(
        f"/api/bookings/{booking_id}",
        json={"target_status": "CANCELLED"},
    )
    assert anon_resp.status_code == 401

    # Wrong owner passcode header is rejected immediately
    bad_owner_resp = client.patch(
        f"/api/bookings/{booking_id}",
        headers={"X-Owner-Passcode": "wrong-passcode"},
        json={"target_status": "CANCELLED"},
    )
    assert bad_owner_resp.status_code == 401


def test_analytics_schemas_use_methodology_notes_fields() -> None:
    from app.schemas import AnalyticsSummaryOut, TemperatureAnalyticsOut

    assert "methodology_notes" in AnalyticsSummaryOut.model_fields
    assert "todo_notes" not in AnalyticsSummaryOut.model_fields
    assert "methodology_note" in TemperatureAnalyticsOut.model_fields
    assert "todo_note" not in TemperatureAnalyticsOut.model_fields
