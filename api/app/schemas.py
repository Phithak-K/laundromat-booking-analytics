"""Pydantic v2 domain schemas with strict ObjectId and Decimal128 serialization."""

from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Any

from bson import ObjectId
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


class ElectricityRateMode(StrEnum):
    FLAT = "FLAT"
    TOU = "TOU"


class TariffApplied(StrEnum):
    FLAT = "FLAT"
    TOU_ON_PEAK = "TOU_ON_PEAK"
    TOU_OFF_PEAK = "TOU_OFF_PEAK"


class CostSource(StrEnum):
    TELEMETRY = "TELEMETRY"
    ESTIMATED = "ESTIMATED"


class CongestionLevel(StrEnum):
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"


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
# Store Tariff & Utility Settings (`store_settings`)
# ---------------------------------------------------------------------------


class StoreSettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: str = "default"
    electricity_rate_mode: ElectricityRateMode = ElectricityRateMode.FLAT
    flat_rate_per_kwh_thb: UnitDecimal = Field(default=Decimal("4.5000"), ge=Decimal("0.0000"))
    tou_on_peak_rate_per_kwh_thb: UnitDecimal = Field(default=Decimal("5.8000"), ge=Decimal("0.0000"))
    tou_off_peak_rate_per_kwh_thb: UnitDecimal = Field(default=Decimal("2.6500"), ge=Decimal("0.0000"))
    water_rate_per_m3_thb: UnitDecimal = Field(default=Decimal("22.0000"), ge=Decimal("0.0000"))
    holding_grace_period_minutes: int = Field(default=15, ge=5, le=60)
    updated_at: UtcDatetime


class StoreSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    electricity_rate_mode: ElectricityRateMode | None = None
    flat_rate_per_kwh_thb: UnitDecimal | None = Field(default=None, ge=Decimal("0.0000"))
    tou_on_peak_rate_per_kwh_thb: UnitDecimal | None = Field(default=None, ge=Decimal("0.0000"))
    tou_off_peak_rate_per_kwh_thb: UnitDecimal | None = Field(default=None, ge=Decimal("0.0000"))
    water_rate_per_m3_thb: UnitDecimal | None = Field(default=None, ge=Decimal("0.0000"))
    holding_grace_period_minutes: int | None = Field(default=None, ge=5, le=60)


# ---------------------------------------------------------------------------
# Machine Schemas
# ---------------------------------------------------------------------------


class MachinePricing(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_price_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    warm_surcharge_thb: MoneyDecimal = Field(default=Decimal("10.00"), ge=Decimal("0.00"))
    hot_surcharge_thb: MoneyDecimal = Field(default=Decimal("20.00"), ge=Decimal("0.00"))


class MachineEnergyProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cold_kwh_per_cycle: UnitDecimal = Field(default=Decimal("0.2500"), ge=Decimal("0.0000"))
    warm_kwh_per_cycle: UnitDecimal = Field(default=Decimal("0.8000"), ge=Decimal("0.0000"))
    hot_kwh_per_cycle: UnitDecimal = Field(default=Decimal("1.5500"), ge=Decimal("0.0000"))
    water_liters_per_cycle: UnitDecimal = Field(ge=Decimal("0.0000"))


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
    maintenance_threshold_cycles: int = Field(default=200, ge=10, le=10000)


class MachineUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str | None = Field(default=None, min_length=2, max_length=80)
    status: MachineStatus | None = None
    pricing: MachinePricing | None = None
    energy_profile: MachineEnergyProfile | None = None
    maintenance_threshold_cycles: int | None = Field(default=None, ge=10, le=10000)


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
    cycle_count: int = 0
    maintenance_threshold_cycles: int = 200
    current_booking_id: PyObjectId | None = None
    updated_at: UtcDatetime


# ---------------------------------------------------------------------------
# Booking Schemas (2-Tier Cost: Estimated Snapshot + Actual Telemetry Cost)
# ---------------------------------------------------------------------------


class PricingSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_price_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    temp_surcharge_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    estimated_electricity_cost_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    estimated_water_cost_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    estimated_energy_cost_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    total_thb: MoneyDecimal = Field(ge=Decimal("0.00"))


class ActualCostSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    actual_kwh: UnitDecimal = Field(ge=Decimal("0.0000"))
    actual_electricity_cost_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    water_cost_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    total_utility_cost_thb: MoneyDecimal = Field(ge=Decimal("0.00"))
    gross_margin_thb: MoneyDecimal
    tariff_applied: TariffApplied
    cost_source: CostSource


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
    actual_cost: ActualCostSnapshot | None = None
    holding_slot_code: str | None = None
    hold_expires_at: UtcDatetime | None = None
    started_at: UtcDatetime | None = None
    wash_completed_at: UtcDatetime | None = None
    holding_moved_at: UtcDatetime | None = None
    picked_up_at: UtcDatetime | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime


class ExpireHoldsResponse(BaseModel):
    expired_count: int
    released_machine_ids: list[PyObjectId]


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


class HoldingSlotReleaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pin: str | None = Field(default=None, pattern=r"^\d{4}$")
    manual_override: bool = False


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


class HoldingSlotAssignResponse(BaseModel):
    """Returned after atomic WASH_COMPLETED -> MOVED_TO_HOLDING transaction.

    `one_time_pin` is populated ONLY once for `LOCKER` slots and never persisted in plaintext.
    """

    slot: HoldingSlotOut
    booking_id: PyObjectId
    machine_released: bool = True
    one_time_pin: str | None = None


class HoldingSlotReleaseResponse(BaseModel):
    slot: HoldingSlotOut
    completed_booking_id: PyObjectId | None = None
    released_via_override: bool = False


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
    duration_seconds: int = Field(default=60, ge=1, le=3600)
    estimated_cost_delta_thb: MoneyDecimal | None = Field(default=None, ge=Decimal("0.00"))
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
    duration_seconds: int = 60
    energy_kwh_delta: UnitDecimal = Decimal("0.0000")
    estimated_cost_delta_thb: MoneyDecimal


class AutoCycleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine_id: PyObjectId
    water_temp: WaterTemperature = WaterTemperature.WARM
    step_delay_ms: int = Field(default=1200, ge=0, le=5000)
    booking_id: PyObjectId | None = None


class AutoCycleResponse(BaseModel):
    machine_id: PyObjectId
    machine_code: str
    water_temp: WaterTemperature
    steps_emitted: int
    total_kwh: UnitDecimal
    total_electricity_cost_thb: MoneyDecimal
    tariff_applied: TariffApplied
    final_machine_status: MachineStatus
    updated_booking_id: PyObjectId | None = None


# ---------------------------------------------------------------------------
# Analytics & Baseline Statistical Forecast Schemas
# ---------------------------------------------------------------------------


class HistoricalSeedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    days: int = Field(default=21, ge=7, le=60)
    clear_existing_demo: bool = False


class HistoricalSeedResponse(BaseModel):
    days_generated: int
    bookings_inserted: int
    telemetry_inserted: int
    skipped_existing: bool = False


class TemperatureBreakdownItem(BaseModel):
    water_temp: WaterTemperature
    booking_count: int
    gross_revenue_thb: MoneyDecimal
    estimated_energy_cost_thb: MoneyDecimal
    actual_kwh: UnitDecimal = Decimal("0.0000")
    actual_utility_cost_thb: MoneyDecimal = Decimal("0.00")
    estimated_margin_thb: MoneyDecimal
    gross_margin_thb: MoneyDecimal = Decimal("0.00")


class AnalyticsSummaryOut(BaseModel):
    generated_at: UtcDatetime
    total_machines: int
    available_machines: int
    active_bookings: int
    occupied_holding_slots: int
    holding_transfer_count: int = 0
    avg_pickup_wait_minutes: UnitDecimal | None = None
    telemetry_points_24h: int
    gross_revenue_thb: MoneyDecimal
    estimated_energy_cost_thb: MoneyDecimal
    actual_utility_cost_thb: MoneyDecimal = Decimal("0.00")
    gross_margin_thb: MoneyDecimal = Decimal("0.00")
    pipeline_status: str = "live"
    todo_notes: list[str]


class TemperatureAnalyticsOut(BaseModel):
    generated_at: UtcDatetime
    items: list[TemperatureBreakdownItem]
    pipeline_status: str = "live"
    todo_note: str


class DailyForecastPoint(BaseModel):
    date: str
    projected_revenue_thb: MoneyDecimal
    revenue_low_thb: MoneyDecimal
    revenue_high_thb: MoneyDecimal
    projected_utility_cost_thb: MoneyDecimal
    projected_gross_margin_thb: MoneyDecimal


class PeakHourSlot(BaseModel):
    day_of_week: int = Field(ge=1, le=7, description="MongoDB $dayOfWeek: 1=Sun .. 7=Sat")
    day_label: str
    hour: int = Field(ge=0, le=23)
    avg_bookings: UnitDecimal
    congestion_level: CongestionLevel


class MaintenanceProjection(BaseModel):
    machine_code: str
    machine_type: MachineType
    cycle_count: int
    maintenance_threshold_cycles: int
    avg_cycles_per_day: UnitDecimal
    estimated_days_remaining: int | None = None


class AnalyticsForecastOut(BaseModel):
    generated_at: UtcDatetime
    method: str = "baseline_weighted_moving_average"
    history_days_used: int
    caveat: str
    next_7_days: list[DailyForecastPoint]
    peak_hours: list[PeakHourSlot]
    maintenance_projections: list[MaintenanceProjection]
