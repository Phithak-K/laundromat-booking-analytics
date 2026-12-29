import type {
  ActiveCycleInfo,
  AnalyticsForecastOut,
  AnalyticsSummaryOut,
  AuditAction,
  AuditLogOut,
  AutoCycleRequest,
  AutoCycleResponse,
  BookingCreate,
  BookingOut,
  BookingStatus,
  BookingTransitionRequest,
  CustomerAuthResponse,
  CustomerLoginRequest,
  CustomerPreferencesUpdate,
  CustomerRegisterRequest,
  CustomerUserOut,
  CycleSource,
  ExpireHoldsResponse,
  HealthResponse,
  HistoricalSeedRequest,
  HistoricalSeedResponse,
  HoldingSlotAssignRequest,
  HoldingSlotAssignResponse,
  HoldingSlotCreate,
  HoldingSlotOut,
  HoldingSlotReleaseRequest,
  HoldingSlotReleaseResponse,
  HoldingSlotType,
  LiveWeatherOut,
  MachineCreate,
  MachineOut,
  MachineScheduleSlotOut,
  MachineStatus,
  MachineType,
  MachineUnloadResponse,
  MachineUpdate,
  MachineUsageSummaryOut,
  MaintenanceLogOut,
  MaintenanceRecordCreate,
  MaintenanceRecordResponse,
  MultiCycleStartRequest,
  MultiCycleStartResponse,
  MultiCycleStopRequest,
  MultiCycleStopResponse,
  OwnerAuthStatusOut,
  StoreSettingsOut,
  StoreSettingsUpdate,
  TelemetryEmitRequest,
  TelemetryRecordOut,
  TemperatureAnalyticsOut,
  TestEmailResponse,
} from "@/types/domain";

export class ApiError extends Error {
  public readonly status: number;
  public readonly detail: string;

  constructor(status: number, detail: string) {
    super(`API Error ${status}: ${detail}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

export function getApiBaseUrl(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_API_URL ??
      process.env.NEXT_PUBLIC_API_URL ??
      "http://localhost:8001"
    );
  }
  return process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8001";
}

export function getWebSocketBaseUrl(): string {
  return process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:8001";
}

function extractErrorDetail(payload: unknown, fallback: string): string {
  if (typeof payload === "object" && payload !== null && "detail" in payload) {
    const detailValue = (payload as { detail: unknown }).detail;
    if (typeof detailValue === "string") {
      return detailValue;
    }
    if (Array.isArray(detailValue)) {
      return JSON.stringify(detailValue);
    }
  }
  return fallback;
}

const OWNER_PASSCODE_STORAGE_KEY = "spinflow_owner_passcode";
const CUSTOMER_TOKEN_STORAGE_KEY = "spinflow_customer_token";

export function getStoredOwnerPasscode(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.sessionStorage.getItem(OWNER_PASSCODE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredOwnerPasscode(passcode: string | null): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (passcode) {
      window.sessionStorage.setItem(OWNER_PASSCODE_STORAGE_KEY, passcode);
    } else {
      window.sessionStorage.removeItem(OWNER_PASSCODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted browsing contexts
  }
}

export function getStoredCustomerToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(CUSTOMER_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredCustomerToken(token: string | null): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (token) {
      window.localStorage.setItem(CUSTOMER_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(CUSTOMER_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

async function requestJson<TResponse>(
  path: string,
  init?: RequestInit
): Promise<TResponse> {
  const url = `${getApiBaseUrl()}${path}`;
  const headers = new Headers(init?.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const ownerPasscode = getStoredOwnerPasscode();
  if (ownerPasscode && !headers.has("X-Owner-Passcode")) {
    headers.set("X-Owner-Passcode", ownerPasscode);
  }
  const customerToken = getStoredCustomerToken();
  if (customerToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${customerToken}`);
  }

  const response = await fetch(url, {
    ...init,
    headers,
    cache: "no-store",
  });

  if (!response.ok) {
    let detail = response.statusText || "Request failed";
    try {
      const errorBody: unknown = await response.json();
      detail = extractErrorDetail(errorBody, detail);
    } catch {
      // Keep fallback status text when body is not JSON
    }
    throw new ApiError(response.status, detail);
  }

  const data: unknown = await response.json();
  return data as TResponse;
}

export function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export function getCurrentWeather(forceRefresh = false): Promise<LiveWeatherOut> {
  const suffix = forceRefresh ? "?force_refresh=true" : "";
  return requestJson<LiveWeatherOut>(`/api/weather/current${suffix}`);
}

export function registerCustomer(
  payload: CustomerRegisterRequest
): Promise<CustomerAuthResponse> {
  return requestJson<CustomerAuthResponse>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loginCustomer(
  payload: CustomerLoginRequest
): Promise<CustomerAuthResponse> {
  return requestJson<CustomerAuthResponse>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getCurrentCustomer(): Promise<CustomerUserOut> {
  return requestJson<CustomerUserOut>("/api/auth/me");
}

export function updateCustomerPreferences(
  payload: CustomerPreferencesUpdate
): Promise<CustomerUserOut> {
  return requestJson<CustomerUserOut>("/api/auth/preferences", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function logoutCustomer(): Promise<{ logged_out: boolean }> {
  return requestJson<{ logged_out: boolean }>("/api/auth/logout", {
    method: "POST",
  });
}

export function sendTestEmail(): Promise<TestEmailResponse> {
  return requestJson<TestEmailResponse>("/api/auth/test-email", {
    method: "POST",
  });
}

export function getStoreSettings(): Promise<StoreSettingsOut> {
  return requestJson<StoreSettingsOut>("/api/settings");
}

export function updateStoreSettings(
  payload: StoreSettingsUpdate
): Promise<StoreSettingsOut> {
  return requestJson<StoreSettingsOut>("/api/settings", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function getOwnerAuthStatus(): Promise<OwnerAuthStatusOut> {
  return requestJson<OwnerAuthStatusOut>("/api/settings/owner-auth");
}

export function verifyOwnerPasscode(passcode: string): Promise<OwnerAuthStatusOut> {
  return requestJson<OwnerAuthStatusOut>("/api/settings/verify-owner", {
    method: "POST",
    body: JSON.stringify({ passcode }),
  });
}

export function listMachines(params?: {
  machine_type?: MachineType;
  status?: MachineStatus;
}): Promise<MachineOut[]> {
  const query = new URLSearchParams();
  if (params?.machine_type) {
    query.set("machine_type", params.machine_type);
  }
  if (params?.status) {
    query.set("status", params.status);
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return requestJson<MachineOut[]>(`/api/machines${suffix}`);
}

export function createMachine(payload: MachineCreate): Promise<MachineOut> {
  return requestJson<MachineOut>("/api/machines", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateMachine(
  machineId: string,
  payload: MachineUpdate
): Promise<MachineOut> {
  return requestJson<MachineOut>(`/api/machines/${encodeURIComponent(machineId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function unloadMachine(machineId: string): Promise<MachineUnloadResponse> {
  return requestJson<MachineUnloadResponse>(
    `/api/machines/${encodeURIComponent(machineId)}/unload`,
    {
      method: "POST",
    }
  );
}

export function listMachineSchedule(
  machineId: string
): Promise<MachineScheduleSlotOut[]> {
  return requestJson<MachineScheduleSlotOut[]>(
    `/api/machines/${encodeURIComponent(machineId)}/schedule`
  );
}

export function listMaintenanceLogs(params?: {
  machine_id?: string;
  limit?: number;
}): Promise<MaintenanceLogOut[]> {
  const query = new URLSearchParams();
  if (params?.machine_id) {
    query.set("machine_id", params.machine_id);
  }
  if (params?.limit !== undefined) {
    query.set("limit", String(params.limit));
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return requestJson<MaintenanceLogOut[]>(`/api/machines/maintenance-logs${suffix}`);
}

export function recordMachineMaintenance(
  machineId: string,
  payload: MaintenanceRecordCreate
): Promise<MaintenanceRecordResponse> {
  return requestJson<MaintenanceRecordResponse>(
    `/api/machines/${encodeURIComponent(machineId)}/maintenance`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function listBookings(params?: {
  status?: BookingStatus;
  mine?: boolean;
  limit?: number;
}): Promise<BookingOut[]> {
  const query = new URLSearchParams();
  if (params?.status) {
    query.set("status", params.status);
  }
  if (params?.mine) {
    query.set("mine", "true");
  }
  if (params?.limit !== undefined) {
    query.set("limit", String(params.limit));
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return requestJson<BookingOut[]>(`/api/bookings${suffix}`);
}

export function createBooking(payload: BookingCreate): Promise<BookingOut> {
  return requestJson<BookingOut>("/api/bookings", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function transitionBooking(
  bookingId: string,
  payload: BookingTransitionRequest
): Promise<BookingOut> {
  return requestJson<BookingOut>(`/api/bookings/${encodeURIComponent(bookingId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function ownerCancelBooking(bookingId: string): Promise<BookingOut> {
  return requestJson<BookingOut>(
    `/api/bookings/${encodeURIComponent(bookingId)}/owner-cancel`,
    { method: "POST" }
  );
}

export function expireStaleHolds(): Promise<ExpireHoldsResponse> {
  return requestJson<ExpireHoldsResponse>("/api/bookings/expire-holds", {
    method: "POST",
  });
}

export function listHoldingSlots(params?: {
  slot_type?: HoldingSlotType;
}): Promise<HoldingSlotOut[]> {
  const query = new URLSearchParams();
  if (params?.slot_type) {
    query.set("slot_type", params.slot_type);
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return requestJson<HoldingSlotOut[]>(`/api/holding-slots${suffix}`);
}

export function createHoldingSlot(
  payload: HoldingSlotCreate
): Promise<HoldingSlotOut> {
  return requestJson<HoldingSlotOut>("/api/holding-slots", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function assignHoldingSlot(
  payload: HoldingSlotAssignRequest
): Promise<HoldingSlotAssignResponse> {
  return requestJson<HoldingSlotAssignResponse>("/api/holding-slots/assign", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function releaseHoldingSlot(
  slotCode: string,
  payload: HoldingSlotReleaseRequest
): Promise<HoldingSlotReleaseResponse> {
  return requestJson<HoldingSlotReleaseResponse>(
    `/api/holding-slots/${encodeURIComponent(slotCode)}/release`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function listRecentTelemetry(params?: {
  machine_id?: string;
  limit?: number;
}): Promise<TelemetryRecordOut[]> {
  const query = new URLSearchParams();
  if (params?.machine_id) {
    query.set("machine_id", params.machine_id);
  }
  if (params?.limit !== undefined) {
    query.set("limit", String(params.limit));
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return requestJson<TelemetryRecordOut[]>(`/api/simulator/telemetry${suffix}`);
}

export function emitTelemetry(
  payload: TelemetryEmitRequest
): Promise<TelemetryRecordOut> {
  return requestJson<TelemetryRecordOut>("/api/simulator/telemetry", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runAutoCycle(payload: AutoCycleRequest): Promise<AutoCycleResponse> {
  return requestJson<AutoCycleResponse>("/api/simulator/auto-cycle", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listActiveCycles(): Promise<ActiveCycleInfo[]> {
  return requestJson<ActiveCycleInfo[]>("/api/simulator/cycles/active");
}

export function startMultiCycles(
  payload: MultiCycleStartRequest
): Promise<MultiCycleStartResponse> {
  return requestJson<MultiCycleStartResponse>("/api/simulator/cycles/start", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function stopMultiCycles(
  payload: MultiCycleStopRequest
): Promise<MultiCycleStopResponse> {
  return requestJson<MultiCycleStopResponse>("/api/simulator/cycles/stop", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getAnalyticsSummary(): Promise<AnalyticsSummaryOut> {
  return requestJson<AnalyticsSummaryOut>("/api/analytics/summary");
}

export function getRevenueByTemperature(): Promise<TemperatureAnalyticsOut> {
  return requestJson<TemperatureAnalyticsOut>("/api/analytics/revenue-by-temperature");
}

export function getMachineUsage(recentLimit = 20): Promise<MachineUsageSummaryOut> {
  return requestJson<MachineUsageSummaryOut>(
    `/api/analytics/machine-usage?recent_limit=${encodeURIComponent(String(recentLimit))}`
  );
}

export function getAnalyticsForecast(historyDays = 90): Promise<AnalyticsForecastOut> {
  return requestJson<AnalyticsForecastOut>(
    `/api/analytics/forecast?history_days=${encodeURIComponent(String(historyDays))}`
  );
}

export function listAuditLogs(params?: {
  action?: AuditAction;
  limit?: number;
}): Promise<AuditLogOut[]> {
  const query = new URLSearchParams();
  if (params?.action) {
    query.set("action", params.action);
  }
  if (params?.limit !== undefined) {
    query.set("limit", String(params.limit));
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return requestJson<AuditLogOut[]>(`/api/analytics/audit-logs${suffix}`);
}

export function seedHistoricalDemo(
  payload?: HistoricalSeedRequest
): Promise<HistoricalSeedResponse> {
  return requestJson<HistoricalSeedResponse>("/api/analytics/seed-history", {
    method: "POST",
    body: JSON.stringify(
      payload ?? { days: 60, clear_existing_demo: false, include_weather_patterns: true }
    ),
  });
}

export type CsvReportKind = "cycle-logs" | "monthly-summary" | "maintenance-logs";

export async function downloadAnalyticsCsv(
  kind: CsvReportKind,
  params?: {
    days?: number;
    source?: CycleSource;
    months?: number;
    machine_id?: string;
  }
): Promise<string> {
  const query = new URLSearchParams();
  if (kind === "cycle-logs") {
    if (params?.days !== undefined) {
      query.set("days", String(params.days));
    }
    if (params?.source) {
      query.set("source", params.source);
    }
  } else if (kind === "monthly-summary") {
    if (params?.months !== undefined) {
      query.set("months", String(params.months));
    }
  } else if (kind === "maintenance-logs") {
    if (params?.machine_id) {
      query.set("machine_id", params.machine_id);
    }
  }

  const suffix = query.toString() ? `?${query.toString()}` : "";
  const url = `${getApiBaseUrl()}/api/analytics/export/${kind}.csv${suffix}`;
  const headers = new Headers({ Accept: "text/csv" });
  const ownerPasscode = getStoredOwnerPasscode();
  if (ownerPasscode) {
    headers.set("X-Owner-Passcode", ownerPasscode);
  }

  const response = await fetch(url, {
    method: "GET",
    headers,
    cache: "no-store",
  });

  if (!response.ok) {
    let detail = response.statusText || "Export failed";
    try {
      const errorBody: unknown = await response.json();
      detail = extractErrorDetail(errorBody, detail);
    } catch {
      // Keep status text when error body is not JSON
    }
    throw new ApiError(response.status, detail);
  }

  const disposition = response.headers.get("Content-Disposition") ?? "";
  const filenameMatch = /filename="([^"]+)"/.exec(disposition);
  const filename = filenameMatch?.[1] ?? `spinflow-${kind}.csv`;

  const blob = await response.blob();
  const objectUrl = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    window.URL.revokeObjectURL(objectUrl);
  }, 1000);

  return filename;
}
