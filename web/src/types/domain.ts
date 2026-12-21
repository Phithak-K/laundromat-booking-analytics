/**
 * Strict TypeScript domain contracts matching `api/app/schemas.py` 1:1.
 *
 * Monetary and utility-cost values are serialized from Python `Decimal` / MongoDB
 * `Decimal128` as fixed-precision decimal strings (`DecimalString`) to preserve
 * exact precision across JSON.
 */

export type DecimalString = string;
export type IsoDateString = string;
export type ObjectIdString = string;

export type MachineType = "WASHER" | "DRYER";

export type MachineStatus =
  | "AVAILABLE"
  | "RESERVED"
  | "RUNNING"
  | "WASH_COMPLETED"
  | "OFFLINE"
  | "MAINTENANCE";

export type WaterTemperature = "COLD" | "WARM" | "HOT";

export type BookingStatus =
  | "RESERVED"
  | "CHECKED_IN"
  | "RUNNING"
  | "WASH_COMPLETED"
  | "MOVED_TO_HOLDING"
  | "COMPLETED"
  | "CANCELLED"
  | "EXPIRED";

export type HoldingSlotType = "BASKET" | "LOCKER";

export type HoldingSlotStatus = "EMPTY" | "OCCUPIED" | "MAINTENANCE";

export type TelemetryEventType =
  | "HEARTBEAT"
  | "CYCLE_STARTED"
  | "SPIN_PHASE"
  | "CYCLE_COMPLETED"
  | "DOOR_OPENED"
  | "FAULT";

export interface MongoHealthStatus {
  connected: boolean;
  replica_set: string | null;
  is_primary: boolean;
  detail: string | null;
}

export interface RedisHealthStatus {
  connected: boolean;
  detail: string | null;
}

export interface WebSocketHealthStatus {
  active_connections: number;
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  timestamp: IsoDateString;
  mongo: MongoHealthStatus;
  redis: RedisHealthStatus;
  websocket: WebSocketHealthStatus;
}

export interface MachinePricing {
  base_price_thb: DecimalString;
  warm_surcharge_thb: DecimalString;
  hot_surcharge_thb: DecimalString;
  overtime_per_min_thb: DecimalString;
}

export interface MachineEnergyProfile {
  rated_kwh_per_cycle: DecimalString;
  water_liters_per_cycle: DecimalString;
  electricity_cost_per_kwh_thb: DecimalString;
}

export interface MachineOut {
  id: ObjectIdString;
  code: string;
  label: string;
  machine_type: MachineType;
  capacity_kg: number;
  status: MachineStatus;
  supported_temps: WaterTemperature[];
  pricing: MachinePricing;
  energy_profile: MachineEnergyProfile;
  current_booking_id: ObjectIdString | null;
  updated_at: IsoDateString;
}

export interface MachineCreate {
  code: string;
  label: string;
  machine_type: MachineType;
  capacity_kg: number;
  supported_temps: WaterTemperature[];
  pricing: MachinePricing;
  energy_profile: MachineEnergyProfile;
}

export interface MachineUpdate {
  label?: string;
  status?: MachineStatus;
  pricing?: MachinePricing;
  energy_profile?: MachineEnergyProfile;
}

export interface PricingSnapshot {
  base_price_thb: DecimalString;
  temp_surcharge_thb: DecimalString;
  overtime_fee_thb: DecimalString;
  estimated_energy_cost_thb: DecimalString;
  total_thb: DecimalString;
}

export interface BookingCreate {
  machine_id: ObjectIdString;
  customer_alias: string;
  water_temp: WaterTemperature;
}

export interface BookingTransitionRequest {
  target_status: BookingStatus;
  holding_slot_code?: string | null;
  note?: string | null;
}

export interface BookingOut {
  id: ObjectIdString;
  booking_code: string;
  machine_id: ObjectIdString;
  machine_code: string;
  customer_alias: string;
  water_temp: WaterTemperature;
  status: BookingStatus;
  pricing_snapshot: PricingSnapshot;
  holding_slot_code: string | null;
  hold_expires_at: IsoDateString | null;
  created_at: IsoDateString;
  updated_at: IsoDateString;
}

export interface HoldingSlotCreate {
  slot_code: string;
  zone: string;
  slot_type?: HoldingSlotType;
}

export interface HoldingSlotAssignRequest {
  booking_id: ObjectIdString;
  slot_code: string;
}

export interface HoldingSlotOut {
  id: ObjectIdString;
  slot_code: string;
  slot_type: HoldingSlotType;
  zone: string;
  status: HoldingSlotStatus;
  current_booking_id: ObjectIdString | null;
  customer_alias: string | null;
  has_pin: boolean;
  pin_expires_at: IsoDateString | null;
  occupied_since: IsoDateString | null;
  updated_at: IsoDateString;
}

export interface TelemetryEmitRequest {
  machine_id: ObjectIdString;
  event_type: TelemetryEventType;
  power_watts: DecimalString;
  water_temp_c: DecimalString;
  drum_rpm: number;
  remaining_seconds: number;
  estimated_cost_delta_thb: DecimalString;
  target_machine_status?: MachineStatus | null;
}

export interface TelemetryMeta {
  machine_id: ObjectIdString;
  machine_code: string;
  machine_type: MachineType;
}

export interface TelemetryRecordOut {
  timestamp: IsoDateString;
  meta: TelemetryMeta;
  event_type: TelemetryEventType;
  power_watts: DecimalString;
  water_temp_c: DecimalString;
  drum_rpm: number;
  remaining_seconds: number;
  estimated_cost_delta_thb: DecimalString;
}

export interface TemperatureBreakdownItem {
  water_temp: WaterTemperature;
  booking_count: number;
  gross_revenue_thb: DecimalString;
  estimated_energy_cost_thb: DecimalString;
  estimated_margin_thb: DecimalString;
}

export interface AnalyticsSummaryOut {
  generated_at: IsoDateString;
  total_machines: number;
  available_machines: number;
  active_bookings: number;
  occupied_holding_slots: number;
  telemetry_points_24h: number;
  gross_revenue_thb: DecimalString;
  estimated_energy_cost_thb: DecimalString;
  pipeline_status: string;
  todo_notes: string[];
}

export interface TemperatureAnalyticsOut {
  generated_at: IsoDateString;
  items: TemperatureBreakdownItem[];
  pipeline_status: string;
  todo_note: string;
}
