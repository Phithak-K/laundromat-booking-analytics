"""Pydantic v2 domain schemas with strict ObjectId and Decimal128 serialization."""

from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Any

from bson import ObjectId
from bson.decimal128 import Decimal128
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, PlainSerializer

from app.utils.serializers import (
    decimal128_to_decimal,
    ensure_utc,
    object_id_to_str,
    quantize_money,
    quantize_unit,
)


def _validate_object_id(value: Any) -> str:
    if isinstance(value, (ObjectId, str)):
        return object_id_to_str(value)
    raise ValueError("Expected a valid 24-character ObjectId string or BSON ObjectId.")


def _validate_money_decimal(value: Any) -> Decimal:
    if isinstance(value, (bool, float)):
        raise ValueError("Binary float is not allowed for monetary values; pass a Decimal or decimal string.")
    dec = decimal128_to_decimal(value)
    return quantize_money(dec)


def _validate_unit_decimal(value: Any) -> Decimal:
    if isinstance(value, (bool, float)):
        raise ValueError("Binary float is not allowed for energy/cost values; pass a Decimal or decimal string.")
    dec = decimal128_to_decimal(value)
    return quantize_unit(dec)


def _validate_utc_datetime(value: Any) -> datetime:
    if isinstance(value, datetime):
        return ensure_utc(value)
    if isinstance(value, str):
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return ensure_utc(parsed)
    raise ValueError("Expected an ISO-8601 datetime string or datetime instance.")


PyObjectId = Annotated[str, BeforeValidator(_validate_object_id)]
MoneyDecimal = Annotated[
    Decimal,
    BeforeValidator(_validate_money_decimal),
    PlainSerializer(lambda v: f"{quantize_money(v):.2f}", return_type=str, when_used="json"),
]
UnitDecimal = Annotated[
    Decimal,
    BeforeValidator(_validate_unit_decimal),
    PlainSerializer(lambda v: f"{quantize_unit(v):.4f}", return_type=str, when_used="json"),
]
UtcDatetime = Annotated[datetime, BeforeValidator(_validate_utc_datetime)]


# ---------------------------------------------------------------------------
# Domain Enums
# ---------------------------------------------------------------------------


class MachineType(StrEnum):
    WASHER = "WASHER"
    DRYER = "DRYER"


class MachineStatus(StrEnum):
    AVAILABLE = "AVAILABLE"
    RESERVED = "RESERVED"
    RUNNING = "RUNNING"
    WASH_COMPLETED = "WASH_COMPLETED"
    OFFLINE = "OFFLINE"
    MAINTENANCE = "MAINTENANCE"


class WaterTemperature(StrEnum):
    COLD = "COLD"
    WARM = "WARM"
    HOT = "HOT"


class BookingStatus(StrEnum):
    RESERVED = "RESERVED"
    CHECKED_IN = "CHECKED_IN"
    RUNNING = "RUNNING"
    WASH_COMPLETED = "WASH_COMPLETED"
    MOVED_TO_HOLDING = "MOVED_TO_HOLDING"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"
    EXPIRED = "EXPIRED"


class HoldingSlotType(StrEnum):
    BASKET = "BASKET"
    LOCKER = "LOCKER"


class HoldingSlotStatus(StrEnum):
    EMPTY = "EMPTY"
    OCCUPIED = "OCCUPIED"
    MAINTENANCE = "MAINTENANCE"


class TelemetryEventType(StrEnum):
    HEARTBEAT = "HEARTBEAT"
    CYCLE_STARTED = "CYCLE_STARTED"
    SPIN_PHASE = "SPIN_PHASE"
    CYCLE_COMPLETED = "CYCLE_COMPLETED"
    DOOR_OPENED = "DOOR_OPENED"
    FAULT = "FAULT"


# Strict finite-state transition contract for bookings
ALLOWED_BOOKING_TRANSITIONS: dict[BookingStatus, set[BookingStatus]] = {
    BookingStatus.RESERVED: {
        BookingStatus.CHECKED_IN,
        BookingStatus.CANCELLED,
        BookingStatus.EXPIRED,
    },
    BookingStatus.CHECKED_IN: {
        BookingStatus.RUNNING,
        BookingStatus.CANCELLED,
    },
    BookingStatus.RUNNING: {
        BookingStatus.WASH_COMPLETED,
    },
    BookingStatus.WASH_COMPLETED: {
        BookingStatus.MOVED_TO_HOLDING,
        BookingStatus.COMPLETED,
    },
    BookingStatus.MOVED_TO_HOLDING: {
        BookingStatus.COMPLETED,
    },
    BookingStatus.COMPLETED: set(),
    BookingStatus.CANCELLED: set(),
    BookingStatus.EXPIRED: set(),
}


# ---------------------------------------------------------------------------
# Health Schemas
# ---------------------------------------------------------------------------


class MongoHealthStatus(BaseModel):
    connected: bool
    replica_set: str | None = None
    is_primary: bool = False
    detail: str | None = None


class RedisHealthStatus(BaseModel):
    connected: bool
    detail: str | None = None


class WebSocketHealthStatus(BaseModel):
    active_connections: int = 0


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    timestamp: UtcDatetime
    mongo: MongoHealthStatus
    redis: RedisHealthStatus
    websocket: WebSocketHealthStatus


# ---------------------------------------------------------------------------
# Machine Schemas
# ---------------------------------------------------------------------------


class MachinePricing(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_price_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    warm_surcharge_thb: MoneyDecimal = Field(default=Decimal("10.00"), ge=Decimal("0.00"))
    hot_surcharge_thb: MoneyDecimal = Field(default=Decimal("20.00"), ge=Decimal("0.00"))
    overtime_per_min_thb: MoneyDecimal = Field(default=Decimal("2.00"), ge=Decimal("0.00"))


class MachineEnergyProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rated_kwh_per_cycle: UnitDecimal = Field(ge=Decimal("0.0000"))
    water_liters_per_cycle: UnitDecimal = Field(ge=Decimal("0.0000"))
    electricity_cost_per_kwh_thb: UnitDecimal = Field(default=Decimal("4.5000"), ge=Decimal("0.0000"))


class MachineCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=2, max_length=20, pattern=r"^[A-Z0-9-]+$")
    label: str = Field(min_length=2, max_length=80)
    machine_type: MachineType
    capacity_kg: int = Field(ge=5, le=50)
    supported_temps: list[WaterTemperature] = Field(
        default_factory=lambda: [WaterTemperature.COLD, WaterTemperature.WARM, WaterTemperature.HOT]
    )
    pricing: MachinePricing
    energy_profile: MachineEnergyProfile


class MachineUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str | None = Field(default=None, min_length=2, max_length=80)
    status: MachineStatus | None = None
    pricing: MachinePricing | None = None
    energy_profile: MachineEnergyProfile | None = None


class MachineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: PyObjectId
    code: str
    label: str
    machine_type: MachineType
    capacity_kg: int
    status: MachineStatus
    supported_temps: list[WaterTemperature]
    pricing: MachinePricing
    energy_profile: MachineEnergyProfile
    current_booking_id: PyObjectId | None = None
    updated_at: UtcDatetime


# ---------------------------------------------------------------------------
# Booking Schemas
# ---------------------------------------------------------------------------


class PricingSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_price_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    temp_surcharge_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    overtime_fee_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    estimated_energy_cost_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    total_thb: MoneyDecimal = Field(ge=Decimal("0.00"))


class BookingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine_id: PyObjectId
    customer_alias: str = Field(min_length=2, max_length=60)
    water_temp: WaterTemperature = WaterTemperature.COLD


class BookingTransitionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_status: BookingStatus
    holding_slot_code: str | None = Field(default=None, max_length=20)
    note: str | None = Field(default=None, max_length=200)


class BookingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: PyObjectId
    booking_code: str
    machine_id: PyObjectId
    machine_code: str
    customer_alias: str
    water_temp: WaterTemperature
    status: BookingStatus
    pricing_snapshot: PricingSnapshot
    holding_slot_code: str | None = None
    hold_expires_at: UtcDatetime | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime


# ---------------------------------------------------------------------------
# Holding Slot (Virtual Locker / Basket Rack) Schemas
# ---------------------------------------------------------------------------


class HoldingSlotCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slot_code: str = Field(min_length=2, max_length=20, pattern=r"^[A-Z0-9-]+$")
    zone: str = Field(min_length=2, max_length=60)
    slot_type: HoldingSlotType = HoldingSlotType.BASKET


class HoldingSlotAssignRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    booking_id: PyObjectId
    slot_code: str = Field(min_length=2, max_length=20)


class HoldingSlotOut(BaseModel):
    """Public holding slot representation (`pin_hash` is stored in MongoDB for LOCKER only and never exposed)."""

    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: PyObjectId
    slot_code: str
    slot_type: HoldingSlotType = HoldingSlotType.BASKET
    zone: str
    status: HoldingSlotStatus
    current_booking_id: PyObjectId | None = None
    customer_alias: str | None = None
    has_pin: bool = False
    pin_expires_at: UtcDatetime | None = None
    occupied_since: UtcDatetime | None = None
    updated_at: UtcDatetime


# ---------------------------------------------------------------------------
# Virtual IoT Simulator Schemas
# ---------------------------------------------------------------------------


class TelemetryEmitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine_id: PyObjectId
    event_type: TelemetryEventType = TelemetryEventType.HEARTBEAT
    power_watts: UnitDecimal = Field(ge=Decimal("0.0000"), le=Decimal("15000.0000"))
    water_temp_c: UnitDecimal = Field(ge=Decimal("0.0000"), le=Decimal("95.0000"))
    drum_rpm: int = Field(ge=0, le=2000)
    remaining_seconds: int = Field(ge=0, le=10800)
    estimated_cost_delta_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    target_machine_status: MachineStatus | None = None


class TelemetryMeta(BaseModel):
    machine_id: PyObjectId
    machine_code: str
    machine_type: MachineType


class TelemetryRecordOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    timestamp: UtcDatetime
    meta: TelemetryMeta
    event_type: TelemetryEventType
    power_watts: UnitDecimal
    water_temp_c: UnitDecimal
    drum_rpm: int
    remaining_seconds: int
    estimated_cost_delta_thb: MoneyDecimal


# ---------------------------------------------------------------------------
# Analytics Schemas (Placeholder Contracts for MongoDB Aggregation Pipelines)
# ---------------------------------------------------------------------------


class TemperatureBreakdownItem(BaseModel):
    water_temp: WaterTemperature
    booking_count: int
    gross_revenue_thb: MoneyDecimal
    estimated_energy_cost_thb: MoneyDecimal
    estimated_margin_thb: MoneyDecimal


class AnalyticsSummaryOut(BaseModel):
    generated_at: UtcDatetime
    total_machines: int
    available_machines: int
    active_bookings: int
    occupied_holding_slots: int
    telemetry_points_24h: int
    gross_revenue_thb: MoneyDecimal
    estimated_energy_cost_thb: MoneyDecimal
    pipeline_status: str = "scaffold"
    todo_notes: list[str]


class TemperatureAnalyticsOut(BaseModel):
    generated_at: UtcDatetime
    items: list[TemperatureBreakdownItem]
    pipeline_status: str = "scaffold"
    todo_note: str
