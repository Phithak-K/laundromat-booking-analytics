"""Pydantic v2 domain schemas with strict ObjectId and Decimal128 serialization."""

from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Any

from bson import ObjectId
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, PlainSerializer, model_validator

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


class BookingMode(StrEnum):
    IMMEDIATE = "IMMEDIATE"
    SCHEDULED = "SCHEDULED"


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


class CycleTimingMode(StrEnum):
    DEMO = "DEMO"
    REALTIME = "REALTIME"


class CycleSource(StrEnum):
    BOOKING = "BOOKING"
    SIMULATOR = "SIMULATOR"
    SYNTHETIC_HISTORY = "SYNTHETIC_HISTORY"


class WeatherCondition(StrEnum):
    SUNNY = "SUNNY"
    CLOUDY = "CLOUDY"
    RAINY = "RAINY"


class PaymentMethod(StrEnum):
    COIN = "COIN"
    QR_PROMPTPAY = "QR_PROMPTPAY"
    BOOKING_PREPAID = "BOOKING_PREPAID"


class MaintenanceType(StrEnum):
    DRUM_CLEAN = "DRUM_CLEAN"
    BELT_CHECK = "BELT_CHECK"
    FILTER_CLEAN = "FILTER_CLEAN"
    REPAIR = "REPAIR"
    INSPECTION = "INSPECTION"


class AuditAction(StrEnum):
    LOCKER_MANUAL_OVERRIDE = "LOCKER_MANUAL_OVERRIDE"
    TARIFF_SETTINGS_UPDATED = "TARIFF_SETTINGS_UPDATED"
    MAINTENANCE_RECORDED = "MAINTENANCE_RECORDED"
    MACHINE_UPDATED = "MACHINE_UPDATED"
    BOOKING_OWNER_CANCELLED = "BOOKING_OWNER_CANCELLED"
    SYSTEM_RECOVERY = "SYSTEM_RECOVERY"


class AuditSeverity(StrEnum):
    INFO = "INFO"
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


class OwnerAuthVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    passcode: str = Field(min_length=4, max_length=32)


class OwnerAuthStatusOut(BaseModel):
    authorized: bool
    enforce_owner_auth: bool
    mode: str


# ---------------------------------------------------------------------------
# Customer Auth (`users`) & Live Weather (`OpenWeatherMap + Redis`)
# ---------------------------------------------------------------------------


def _normalize_email(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Expected an email string.")
    cleaned = value.strip().lower()
    if "@" not in cleaned or "." not in cleaned.split("@")[-1] or len(cleaned) < 5 or len(cleaned) > 120:
        raise ValueError("กรุณากรอกอีเมลให้ถูกต้อง (เช่น name@gmail.com)")
    return cleaned


EmailStrNormalized = Annotated[str, BeforeValidator(_normalize_email)]


class CustomerRegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStrNormalized
    password: str = Field(min_length=6, max_length=128)
    display_name: str = Field(min_length=2, max_length=60)


class CustomerLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStrNormalized
    password: str = Field(min_length=1, max_length=128)


class CustomerUserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: PyObjectId
    email: str
    display_name: str
    role: str = "CUSTOMER"
    email_notifications_enabled: bool = True
    created_at: UtcDatetime


class CustomerAuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: CustomerUserOut


class CustomerPreferencesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email_notifications_enabled: bool


class TestEmailResponse(BaseModel):
    sent: bool
    detail: str
    recipient: str


class LiveWeatherOut(BaseModel):
    weather_condition: WeatherCondition
    city: str
    description: str
    temp_c: float
    humidity_pct: int
    rain_1h_mm: float = 0.0
    weather_code: int = 800
    source: str
    cached: bool = False
    fetched_at: UtcDatetime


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
    last_maintained_cycle_count: int = 0
    cycles_since_maintenance: int = 0
    last_maintained_at: UtcDatetime | None = None
    maintenance_threshold_cycles: int = 200
    current_booking_id: PyObjectId | None = None
    updated_at: UtcDatetime

    @model_validator(mode="after")
    def _compute_cycles_since_maintenance(self) -> "MachineOut":
        self.cycles_since_maintenance = max(0, self.cycle_count - self.last_maintained_cycle_count)
        return self


class MachineUnloadResponse(BaseModel):
    machine: MachineOut
    completed_booking_id: PyObjectId | None = None
    door_event_emitted: bool = True


class MaintenanceRecordCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    maintenance_type: MaintenanceType = MaintenanceType.DRUM_CLEAN
    performed_by: str = Field(default="เจ้าของร้าน", min_length=2, max_length=60)
    notes: str = Field(default="", max_length=300)
    cost_thb: MoneyDecimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    reset_cycle_counter: bool = True
    restore_available: bool = True
    new_threshold_cycles: int | None = Field(default=None, ge=10, le=10000)


class MaintenanceLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: PyObjectId
    machine_id: PyObjectId
    machine_code: str
    machine_type: MachineType
    maintenance_type: MaintenanceType
    performed_by: str
    notes: str
    cost_thb: MoneyDecimal
    cycles_at_maintenance: int
    cycles_since_previous: int
    counter_reset: bool
    next_threshold_cycles: int
    performed_at: UtcDatetime


class MaintenanceRecordResponse(BaseModel):
    machine: MachineOut
    log: MaintenanceLogOut


class AuditLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: PyObjectId
    action: AuditAction
    severity: AuditSeverity
    actor: str
    target_type: str
    target_id: str
    summary: str
    changes: dict[str, Any] = Field(default_factory=dict)
    created_at: UtcDatetime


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
    booking_mode: BookingMode = BookingMode.IMMEDIATE
    wash_start_at: UtcDatetime | None = None
    duration_minutes: int | None = Field(default=None, ge=15, le=120)
    pickup_scheduled_at: UtcDatetime | None = None


class BookingTransitionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_status: BookingStatus
    holding_slot_code: str | None = Field(default=None, max_length=20)
    note: str | None = Field(default=None, max_length=200)
    payment_method: PaymentMethod | None = None
    amount_inserted_thb: MoneyDecimal | None = Field(default=None, ge=Decimal("0.00"))
    change_returned_thb: MoneyDecimal | None = Field(default=None, ge=Decimal("0.00"))


class BookingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: PyObjectId
    booking_code: str
    machine_id: PyObjectId
    machine_code: str
    customer_alias: str
    customer_user_id: PyObjectId | None = None
    customer_email: str | None = None
    booking_mode: BookingMode = BookingMode.IMMEDIATE
    water_temp: WaterTemperature
    status: BookingStatus
    pricing_snapshot: PricingSnapshot
    actual_cost: ActualCostSnapshot | None = None
    holding_slot_code: str | None = None
    wash_start_at: UtcDatetime | None = None
    wash_end_at: UtcDatetime | None = None
    pickup_scheduled_at: UtcDatetime | None = None
    auto_hold_after_wash: bool = False
    hold_expires_at: UtcDatetime | None = None
    started_at: UtcDatetime | None = None
    wash_completed_at: UtcDatetime | None = None
    holding_moved_at: UtcDatetime | None = None
    picked_up_at: UtcDatetime | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime


class MachineScheduleSlotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    booking_id: PyObjectId
    booking_code: str
    machine_code: str
    booking_mode: BookingMode = BookingMode.IMMEDIATE
    status: BookingStatus
    water_temp: WaterTemperature
    wash_start_at: UtcDatetime
    wash_end_at: UtcDatetime
    pickup_scheduled_at: UtcDatetime | None = None
    auto_hold_after_wash: bool = False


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


class CycleStartItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine_id: PyObjectId
    water_temp: WaterTemperature = WaterTemperature.WARM
    mode: CycleTimingMode = CycleTimingMode.DEMO
    duration_minutes: int = Field(default=30, ge=1, le=120)
    step_delay_ms: int = Field(default=1600, ge=0, le=5000)
    stagger_delay_ms: int = Field(default=0, ge=0, le=5000)
    realtime_tick_seconds: int = Field(default=15, ge=1, le=60)
    weather_condition: WeatherCondition | None = None
    payment_method: PaymentMethod = PaymentMethod.COIN
    payment_inserted_thb: MoneyDecimal | None = Field(default=None, ge=Decimal("0.00"))
    booking_id: PyObjectId | None = None


class MultiCycleStartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cycles: list[CycleStartItem] = Field(min_length=1, max_length=20)


class ActiveCycleInfo(BaseModel):
    machine_id: PyObjectId
    machine_code: str
    water_temp: WaterTemperature
    mode: CycleTimingMode = CycleTimingMode.DEMO
    payment_method: PaymentMethod = PaymentMethod.COIN
    required_amount_thb: MoneyDecimal = Decimal("0.00")
    amount_inserted_thb: MoneyDecimal = Decimal("0.00")
    change_returned_thb: MoneyDecimal = Decimal("0.00")
    started_at: UtcDatetime
    estimated_finish_at: UtcDatetime
    duration_seconds_total: int = Field(ge=1)
    remaining_seconds: int = Field(ge=0)
    current_step: int
    total_steps: int


class MultiCycleStartResponse(BaseModel):
    started: list[ActiveCycleInfo]
    skipped_machine_ids: list[PyObjectId]


class MultiCycleStopRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine_ids: list[PyObjectId] | None = None
    stop_all: bool = False


class MultiCycleStopResponse(BaseModel):
    stopped_machine_ids: list[PyObjectId]


# ---------------------------------------------------------------------------
# Analytics & Baseline Statistical Forecast Schemas
# ---------------------------------------------------------------------------


class HistoricalSeedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    days: int = Field(default=60, ge=7, le=90)
    clear_existing_demo: bool = False
    include_weather_patterns: bool = True


class HistoricalSeedResponse(BaseModel):
    days_generated: int
    bookings_inserted: int
    cycle_logs_inserted: int = 0
    telemetry_inserted: int
    machines_cycle_counts_synced: bool = True
    skipped_existing: bool = False


class MachineCycleLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: PyObjectId
    machine_id: PyObjectId
    machine_code: str
    machine_type: MachineType
    capacity_kg: int
    cycle_number: int = Field(ge=1)
    source: CycleSource
    timing_mode: CycleTimingMode
    booking_id: PyObjectId | None = None
    water_temp: WaterTemperature
    weather_condition: WeatherCondition
    is_weekend: bool
    started_at: UtcDatetime
    completed_at: UtcDatetime
    planned_duration_minutes: int
    actual_duration_seconds: int
    energy_kwh: UnitDecimal
    electricity_cost_thb: MoneyDecimal
    water_cost_thb: MoneyDecimal
    total_utility_cost_thb: MoneyDecimal
    revenue_thb: MoneyDecimal
    gross_margin_thb: MoneyDecimal
    payment_method: PaymentMethod = PaymentMethod.COIN
    amount_inserted_thb: MoneyDecimal | None = None
    change_returned_thb: MoneyDecimal = Decimal("0.00")
    tariff_applied: TariffApplied


class MachineUsageStatsItem(BaseModel):
    machine_id: PyObjectId
    machine_code: str
    machine_type: MachineType
    capacity_kg: int
    cycle_count: int
    last_maintained_cycle_count: int = 0
    cycles_since_maintenance: int = 0
    logged_cycles: int
    booking_cycles: int
    simulator_cycles: int
    synthetic_cycles: int
    cold_cycles: int
    warm_cycles: int
    hot_cycles: int
    total_kwh: UnitDecimal
    total_revenue_thb: MoneyDecimal
    total_utility_cost_thb: MoneyDecimal
    total_gross_margin_thb: MoneyDecimal = Decimal("0.00")
    avg_revenue_per_cycle_thb: MoneyDecimal = Decimal("0.00")
    maintenance_threshold_cycles: int
    last_used_at: UtcDatetime | None = None


class MachineUsageSummaryOut(BaseModel):
    generated_at: UtcDatetime
    total_logged_cycles: int
    machines: list[MachineUsageStatsItem]
    recent_logs: list[MachineCycleLogOut]


class WeatherDemandImpact(BaseModel):
    weather_condition: WeatherCondition
    days_observed: int
    avg_cycles_per_day: UnitDecimal
    dryer_share_pct: UnitDecimal
    avg_daily_revenue_thb: MoneyDecimal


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
    methodology_notes: list[str]


class TemperatureAnalyticsOut(BaseModel):
    generated_at: UtcDatetime
    items: list[TemperatureBreakdownItem]
    pipeline_status: str = "live"
    methodology_note: str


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
    machine_id: PyObjectId | None = None
    machine_code: str
    machine_type: MachineType
    cycle_count: int
    last_maintained_cycle_count: int = 0
    cycles_since_maintenance: int = 0
    last_maintained_at: UtcDatetime | None = None
    maintenance_threshold_cycles: int
    avg_cycles_per_day: UnitDecimal
    estimated_days_remaining: int | None = None


class AnalyticsForecastOut(BaseModel):
    generated_at: UtcDatetime
    method: str = "baseline_weighted_moving_average_seasonal"
    history_days_used: int
    total_cycles_analyzed: int = 0
    caveat: str
    next_7_days: list[DailyForecastPoint]
    peak_hours: list[PeakHourSlot]
    weather_impact: list[WeatherDemandImpact] = Field(default_factory=list)
    maintenance_projections: list[MaintenanceProjection]
