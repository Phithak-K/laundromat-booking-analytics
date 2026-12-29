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

export type BookingMode = "IMMEDIATE" | "SCHEDULED";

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

export type ElectricityRateMode = "FLAT" | "TOU";
export type TariffApplied = "FLAT" | "TOU_ON_PEAK" | "TOU_OFF_PEAK";
export type CostSource = "TELEMETRY" | "ESTIMATED";
export type CongestionLevel = "LOW" | "MEDIUM" | "HIGH";
export type CycleTimingMode = "DEMO" | "REALTIME";
export type CycleSource = "BOOKING" | "SIMULATOR" | "SYNTHETIC_HISTORY";
export type WeatherCondition = "SUNNY" | "CLOUDY" | "RAINY";
export type PaymentMethod = "COIN" | "QR_PROMPTPAY" | "BOOKING_PREPAID";
export type MaintenanceType =
  | "DRUM_CLEAN"
  | "BELT_CHECK"
  | "FILTER_CLEAN"
  | "REPAIR"
  | "INSPECTION";

export type AuditAction =
  | "LOCKER_MANUAL_OVERRIDE"
  | "TARIFF_SETTINGS_UPDATED"
  | "MAINTENANCE_RECORDED"
  | "MACHINE_UPDATED"
  | "BOOKING_OWNER_CANCELLED"
  | "SYSTEM_RECOVERY";

export type AuditSeverity = "INFO" | "MEDIUM" | "HIGH";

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

export interface StoreSettingsOut {
  id: string;
  electricity_rate_mode: ElectricityRateMode;
  flat_rate_per_kwh_thb: DecimalString;
  tou_on_peak_rate_per_kwh_thb: DecimalString;
  tou_off_peak_rate_per_kwh_thb: DecimalString;
  water_rate_per_m3_thb: DecimalString;
  holding_grace_period_minutes: number;
  updated_at: IsoDateString;
}

export interface StoreSettingsUpdate {
  electricity_rate_mode?: ElectricityRateMode;
  flat_rate_per_kwh_thb?: DecimalString;
  tou_on_peak_rate_per_kwh_thb?: DecimalString;
  tou_off_peak_rate_per_kwh_thb?: DecimalString;
  water_rate_per_m3_thb?: DecimalString;
  holding_grace_period_minutes?: number;
}

export interface OwnerAuthStatusOut {
  authorized: boolean;
  enforce_owner_auth: boolean;
  mode: string;
}

export interface CustomerRegisterRequest {
  email: string;
  password: string;
  display_name: string;
}

export interface CustomerLoginRequest {
  email: string;
  password: string;
}

export interface CustomerUserOut {
  id: ObjectIdString;
  email: string;
  display_name: string;
  role: string;
  email_notifications_enabled: boolean;
  created_at: IsoDateString;
}

export interface CustomerAuthResponse {
  access_token: string;
  token_type: string;
  user: CustomerUserOut;
}

export interface CustomerPreferencesUpdate {
  email_notifications_enabled: boolean;
}

export interface TestEmailResponse {
  sent: boolean;
  detail: string;
  recipient: string;
}

export interface LiveWeatherOut {
  weather_condition: WeatherCondition;
  city: string;
  description: string;
  temp_c: number;
  humidity_pct: number;
  rain_1h_mm: number;
  weather_code: number;
  source: string;
  cached: boolean;
  fetched_at: IsoDateString;
}

export interface MachinePricing {
  base_price_thb: DecimalString;
  warm_surcharge_thb: DecimalString;
  hot_surcharge_thb: DecimalString;
}

export interface MachineEnergyProfile {
  cold_kwh_per_cycle: DecimalString;
  warm_kwh_per_cycle: DecimalString;
  hot_kwh_per_cycle: DecimalString;
  water_liters_per_cycle: DecimalString;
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
  cycle_count: number;
  last_maintained_cycle_count: number;
  cycles_since_maintenance: number;
  last_maintained_at: IsoDateString | null;
  maintenance_threshold_cycles: number;
  current_booking_id: ObjectIdString | null;
  updated_at: IsoDateString;
}

export interface MachineUnloadResponse {
  machine: MachineOut;
  completed_booking_id: ObjectIdString | null;
  door_event_emitted: boolean;
}

export interface MaintenanceRecordCreate {
  maintenance_type?: MaintenanceType;
  performed_by?: string;
  notes?: string;
  cost_thb?: DecimalString;
  reset_cycle_counter?: boolean;
  restore_available?: boolean;
  new_threshold_cycles?: number | null;
}

export interface MaintenanceLogOut {
  id: ObjectIdString;
  machine_id: ObjectIdString;
  machine_code: string;
  machine_type: MachineType;
  maintenance_type: MaintenanceType;
  performed_by: string;
  notes: string;
  cost_thb: DecimalString;
  cycles_at_maintenance: number;
  cycles_since_previous: number;
  counter_reset: boolean;
  next_threshold_cycles: number;
  performed_at: IsoDateString;
}

export interface MaintenanceRecordResponse {
  machine: MachineOut;
  log: MaintenanceLogOut;
}

export interface AuditLogOut {
  id: ObjectIdString;
  action: AuditAction;
  severity: AuditSeverity;
  actor: string;
  target_type: string;
  target_id: string;
  summary: string;
  changes: Record<string, unknown>;
  created_at: IsoDateString;
}

export interface MachineCreate {
  code: string;
  label: string;
  machine_type: MachineType;
  capacity_kg: number;
  supported_temps: WaterTemperature[];
  pricing: MachinePricing;
  energy_profile: MachineEnergyProfile;
  maintenance_threshold_cycles?: number;
}

export interface MachineUpdate {
  label?: string;
  status?: MachineStatus;
  pricing?: MachinePricing;
  energy_profile?: MachineEnergyProfile;
  maintenance_threshold_cycles?: number;
}

export interface PricingSnapshot {
  base_price_thb: DecimalString;
  temp_surcharge_thb: DecimalString;
  estimated_electricity_cost_thb: DecimalString;
  estimated_water_cost_thb: DecimalString;
  estimated_energy_cost_thb: DecimalString;
  total_thb: DecimalString;
}

export interface ActualCostSnapshot {
  actual_kwh: DecimalString;
  actual_electricity_cost_thb: DecimalString;
  water_cost_thb: DecimalString;
  total_utility_cost_thb: DecimalString;
  gross_margin_thb: DecimalString;
  tariff_applied: TariffApplied;
  cost_source: CostSource;
}

export interface BookingCreate {
  machine_id: ObjectIdString;
  customer_alias: string;
  water_temp: WaterTemperature;
  booking_mode?: BookingMode;
  wash_start_at?: IsoDateString | null;
  duration_minutes?: number | null;
  pickup_scheduled_at?: IsoDateString | null;
}

export interface BookingTransitionRequest {
  target_status: BookingStatus;
  holding_slot_code?: string | null;
  note?: string | null;
  payment_method?: PaymentMethod | null;
  amount_inserted_thb?: DecimalString | null;
  change_returned_thb?: DecimalString | null;
}

export interface BookingOut {
  id: ObjectIdString;
  booking_code: string;
  machine_id: ObjectIdString;
  machine_code: string;
  customer_alias: string;
  customer_user_id: ObjectIdString | null;
  customer_email: string | null;
  booking_mode: BookingMode;
  water_temp: WaterTemperature;
  status: BookingStatus;
  pricing_snapshot: PricingSnapshot;
  actual_cost: ActualCostSnapshot | null;
  holding_slot_code: string | null;
  wash_start_at: IsoDateString | null;
  wash_end_at: IsoDateString | null;
  pickup_scheduled_at: IsoDateString | null;
  auto_hold_after_wash: boolean;
  hold_expires_at: IsoDateString | null;
  started_at: IsoDateString | null;
  wash_completed_at: IsoDateString | null;
  holding_moved_at: IsoDateString | null;
  picked_up_at: IsoDateString | null;
  created_at: IsoDateString;
  updated_at: IsoDateString;
}

export interface MachineScheduleSlotOut {
  booking_id: ObjectIdString;
  booking_code: string;
  machine_code: string;
  booking_mode: BookingMode;
  status: BookingStatus;
  water_temp: WaterTemperature;
  wash_start_at: IsoDateString;
  wash_end_at: IsoDateString;
  pickup_scheduled_at: IsoDateString | null;
  auto_hold_after_wash: boolean;
}

export interface ExpireHoldsResponse {
  expired_count: number;
  released_machine_ids: ObjectIdString[];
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

export interface HoldingSlotReleaseRequest {
  pin?: string | null;
  manual_override?: boolean;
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

export interface HoldingSlotAssignResponse {
  slot: HoldingSlotOut;
  booking_id: ObjectIdString;
  machine_released: boolean;
  one_time_pin: string | null;
}

export interface HoldingSlotReleaseResponse {
  slot: HoldingSlotOut;
  completed_booking_id: ObjectIdString | null;
  released_via_override: boolean;
}

export interface TelemetryEmitRequest {
  machine_id: ObjectIdString;
  event_type: TelemetryEventType;
  power_watts: DecimalString;
  water_temp_c: DecimalString;
  drum_rpm: number;
  remaining_seconds: number;
  duration_seconds?: number;
  estimated_cost_delta_thb?: DecimalString | null;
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
  duration_seconds: number;
  energy_kwh_delta: DecimalString;
  estimated_cost_delta_thb: DecimalString;
}

export interface AutoCycleRequest {
  machine_id: ObjectIdString;
  water_temp: WaterTemperature;
  step_delay_ms?: number;
  booking_id?: ObjectIdString | null;
}

export interface AutoCycleResponse {
  machine_id: ObjectIdString;
  machine_code: string;
  water_temp: WaterTemperature;
  steps_emitted: number;
  total_kwh: DecimalString;
  total_electricity_cost_thb: DecimalString;
  tariff_applied: TariffApplied;
  final_machine_status: MachineStatus;
  updated_booking_id: ObjectIdString | null;
}

export interface CycleStartItem {
  machine_id: ObjectIdString;
  water_temp: WaterTemperature;
  mode?: CycleTimingMode;
  duration_minutes?: number;
  step_delay_ms?: number;
  stagger_delay_ms?: number;
  realtime_tick_seconds?: number;
  weather_condition?: WeatherCondition;
  payment_method?: PaymentMethod;
  payment_inserted_thb?: DecimalString | null;
  booking_id?: ObjectIdString | null;
}

export interface MultiCycleStartRequest {
  cycles: CycleStartItem[];
}

export interface ActiveCycleInfo {
  machine_id: ObjectIdString;
  machine_code: string;
  water_temp: WaterTemperature;
  mode: CycleTimingMode;
  payment_method: PaymentMethod;
  required_amount_thb: DecimalString;
  amount_inserted_thb: DecimalString;
  change_returned_thb: DecimalString;
  started_at: IsoDateString;
  estimated_finish_at: IsoDateString;
  duration_seconds_total: number;
  remaining_seconds: number;
  current_step: number;
  total_steps: number;
}

export interface MultiCycleStartResponse {
  started: ActiveCycleInfo[];
  skipped_machine_ids: ObjectIdString[];
}

export interface MultiCycleStopRequest {
  machine_ids?: ObjectIdString[] | null;
  stop_all?: boolean;
}

export interface MultiCycleStopResponse {
  stopped_machine_ids: ObjectIdString[];
}

export interface HistoricalSeedRequest {
  days?: number;
  clear_existing_demo?: boolean;
  include_weather_patterns?: boolean;
}

export interface HistoricalSeedResponse {
  days_generated: number;
  bookings_inserted: number;
  cycle_logs_inserted: number;
  telemetry_inserted: number;
  machines_cycle_counts_synced: boolean;
  skipped_existing: boolean;
}

export interface MachineCycleLogOut {
  id: ObjectIdString;
  machine_id: ObjectIdString;
  machine_code: string;
  machine_type: MachineType;
  capacity_kg: number;
  cycle_number: number;
  source: CycleSource;
  timing_mode: CycleTimingMode;
  booking_id: ObjectIdString | null;
  water_temp: WaterTemperature;
  weather_condition: WeatherCondition;
  is_weekend: boolean;
  started_at: IsoDateString;
  completed_at: IsoDateString;
  planned_duration_minutes: number;
  actual_duration_seconds: number;
  energy_kwh: DecimalString;
  electricity_cost_thb: DecimalString;
  water_cost_thb: DecimalString;
  total_utility_cost_thb: DecimalString;
  revenue_thb: DecimalString;
  gross_margin_thb: DecimalString;
  payment_method: PaymentMethod;
  amount_inserted_thb: DecimalString | null;
  change_returned_thb: DecimalString;
  tariff_applied: TariffApplied;
}

export interface MachineUsageStatsItem {
  machine_id: ObjectIdString;
  machine_code: string;
  machine_type: MachineType;
  capacity_kg: number;
  cycle_count: number;
  last_maintained_cycle_count: number;
  cycles_since_maintenance: number;
  logged_cycles: number;
  booking_cycles: number;
  simulator_cycles: number;
  synthetic_cycles: number;
  cold_cycles: number;
  warm_cycles: number;
  hot_cycles: number;
  total_kwh: DecimalString;
  total_revenue_thb: DecimalString;
  total_utility_cost_thb: DecimalString;
  total_gross_margin_thb: DecimalString;
  avg_revenue_per_cycle_thb: DecimalString;
  maintenance_threshold_cycles: number;
  last_used_at: IsoDateString | null;
}

export interface MachineUsageSummaryOut {
  generated_at: IsoDateString;
  total_logged_cycles: number;
  machines: MachineUsageStatsItem[];
  recent_logs: MachineCycleLogOut[];
}

export interface WeatherDemandImpact {
  weather_condition: WeatherCondition;
  days_observed: number;
  avg_cycles_per_day: DecimalString;
  dryer_share_pct: DecimalString;
  avg_daily_revenue_thb: DecimalString;
}

export interface TemperatureBreakdownItem {
  water_temp: WaterTemperature;
  booking_count: number;
  gross_revenue_thb: DecimalString;
  estimated_energy_cost_thb: DecimalString;
  actual_kwh: DecimalString;
  actual_utility_cost_thb: DecimalString;
  estimated_margin_thb: DecimalString;
  gross_margin_thb: DecimalString;
}

export interface AnalyticsSummaryOut {
  generated_at: IsoDateString;
  total_machines: number;
  available_machines: number;
  active_bookings: number;
  occupied_holding_slots: number;
  holding_transfer_count: number;
  avg_pickup_wait_minutes: DecimalString | null;
  telemetry_points_24h: number;
  gross_revenue_thb: DecimalString;
  estimated_energy_cost_thb: DecimalString;
  actual_utility_cost_thb: DecimalString;
  gross_margin_thb: DecimalString;
  pipeline_status: string;
  methodology_notes: string[];
}

export interface TemperatureAnalyticsOut {
  generated_at: IsoDateString;
  items: TemperatureBreakdownItem[];
  pipeline_status: string;
  methodology_note: string;
}

export interface DailyForecastPoint {
  date: string;
  projected_revenue_thb: DecimalString;
  revenue_low_thb: DecimalString;
  revenue_high_thb: DecimalString;
  projected_utility_cost_thb: DecimalString;
  projected_gross_margin_thb: DecimalString;
}

export interface PeakHourSlot {
  day_of_week: number;
  day_label: string;
  hour: number;
  avg_bookings: DecimalString;
  congestion_level: CongestionLevel;
}

export interface MaintenanceProjection {
  machine_id: ObjectIdString | null;
  machine_code: string;
  machine_type: MachineType;
  cycle_count: number;
  last_maintained_cycle_count: number;
  cycles_since_maintenance: number;
  last_maintained_at: IsoDateString | null;
  maintenance_threshold_cycles: number;
  avg_cycles_per_day: DecimalString;
  estimated_days_remaining: number | null;
}

export interface AnalyticsForecastOut {
  generated_at: IsoDateString;
  method: string;
  history_days_used: number;
  total_cycles_analyzed: number;
  caveat: string;
  next_7_days: DailyForecastPoint[];
  peak_hours: PeakHourSlot[];
  weather_impact: WeatherDemandImpact[];
  maintenance_projections: MaintenanceProjection[];
}
