"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { LiveClockBadge } from "@/components/LiveClockBadge";
import { LiveWeatherBadge } from "@/components/LiveWeatherBadge";
import { MetricCard } from "@/components/MetricCard";
import { ShopFloorBay } from "@/components/ShopFloorBay";
import { ActiveBookingsPanel } from "@/components/owner/ActiveBookingsPanel";
import { AuditTrailPanel } from "@/components/owner/AuditTrailPanel";
import { ExportReportBar } from "@/components/owner/ExportReportBar";
import { ForecastSection } from "@/components/owner/ForecastSection";
import { GracefulTurnoverQueue } from "@/components/owner/GracefulTurnoverQueue";
import { HoldingQueuePanel } from "@/components/owner/HoldingQueuePanel";
import { MachineFleetTable } from "@/components/owner/MachineFleetTable";
import { MachineUsageLedger } from "@/components/owner/MachineUsageLedger";
import { MaintenancePanel } from "@/components/owner/MaintenancePanel";
import { OwnerPinGate } from "@/components/owner/OwnerPinGate";
import { TariffSettingsForm } from "@/components/owner/TariffSettingsForm";
import { TemperatureMarginChart } from "@/components/owner/TemperatureMarginChart";
import {
  ApiError,
  assignHoldingSlot,
  createHoldingSlot,
  createMachine,
  downloadAnalyticsCsv,
  getAnalyticsForecast,
  getAnalyticsSummary,
  getMachineUsage,
  getOwnerAuthStatus,
  getRevenueByTemperature,
  getStoreSettings,
  listAuditLogs,
  listBookings,
  listHoldingSlots,
  listMachines,
  listMaintenanceLogs,
  ownerCancelBooking,
  recordMachineMaintenance,
  releaseHoldingSlot,
  seedHistoricalDemo,
  setStoredOwnerPasscode,
  unloadMachine,
  updateMachine,
  updateStoreSettings,
} from "@/lib/api";
import type { CsvReportKind } from "@/lib/api";
import { formatDateTime, formatDecimal, formatThb } from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  AnalyticsForecastOut,
  AnalyticsSummaryOut,
  AuditLogOut,
  BookingOut,
  CycleSource,
  ElectricityRateMode,
  HoldingSlotCreate,
  HoldingSlotOut,
  MachineCreate,
  MachineOut,
  MachineStatus,
  MachineUsageSummaryOut,
  MaintenanceLogOut,
  MaintenanceRecordCreate,
  OwnerAuthStatusOut,
  StoreSettingsOut,
  TelemetryRecordOut,
  TemperatureAnalyticsOut,
} from "@/types/domain";

interface IssuedPinNotice {
  slotCode: string;
  bookingCode: string;
  pin: string;
}

export default function OwnerDashboardPage() {
  const [summary, setSummary] = useState<AnalyticsSummaryOut | null>(null);
  const [tempAnalytics, setTempAnalytics] = useState<TemperatureAnalyticsOut | null>(null);
  const [forecast, setForecast] = useState<AnalyticsForecastOut | null>(null);
  const [machineUsage, setMachineUsage] = useState<MachineUsageSummaryOut | null>(null);
  const [storeSettings, setStoreSettings] = useState<StoreSettingsOut | null>(null);
  const [ownerAuth, setOwnerAuth] = useState<OwnerAuthStatusOut | null>(null);
  const [gateLocked, setGateLocked] = useState<boolean>(false);
  const [seedDays, setSeedDays] = useState<number>(60);
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [maintenanceLogs, setMaintenanceLogs] = useState<MaintenanceLogOut[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogOut[]>([]);
  const [selectedMaintenanceMachineId, setSelectedMaintenanceMachineId] = useState<string>("");
  const [liveTelemetryByMachine, setLiveTelemetryByMachine] = useState<
    Record<string, TelemetryRecordOut>
  >({});
  const [holdingSlots, setHoldingSlots] = useState<HoldingSlotOut[]>([]);
  const [completedBookings, setCompletedBookings] = useState<BookingOut[]>([]);
  const [activeBookings, setActiveBookings] = useState<BookingOut[]>([]);
  const [selectedSlotByBooking, setSelectedSlotByBooking] = useState<Record<string, string>>({});
  const [issuedPin, setIssuedPin] = useState<IssuedPinNotice | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Editable store_settings form state
  const [rateMode, setRateMode] = useState<ElectricityRateMode>("FLAT");
  const [flatRate, setFlatRate] = useState<string>("4.5000");
  const [touOnPeak, setTouOnPeak] = useState<string>("5.8000");
  const [touOffPeak, setTouOffPeak] = useState<string>("2.6500");
  const [waterRate, setWaterRate] = useState<string>("22.0000");

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const [
        summaryRes,
        tempRes,
        forecastRes,
        usageRes,
        settingsRes,
        authRes,
        machinesRes,
        slotsRes,
        recentBookingsRes,
        maintenanceLogsRes,
        auditLogsRes,
      ] = await Promise.all([
        getAnalyticsSummary(),
        getRevenueByTemperature(),
        getAnalyticsForecast(90),
        getMachineUsage(20),
        getStoreSettings(),
        getOwnerAuthStatus(),
        listMachines(),
        listHoldingSlots(),
        listBookings({ limit: 40 }),
        listMaintenanceLogs({ limit: 30 }),
        listAuditLogs({ limit: 40 }),
      ]);
      setSummary(summaryRes);
      setTempAnalytics(tempRes);
      setForecast(forecastRes);
      setMachineUsage(usageRes);
      setStoreSettings(settingsRes);
      setOwnerAuth(authRes);
      if (authRes.enforce_owner_auth && !authRes.authorized) {
        setGateLocked(true);
      }
      if (!silent) {
        setRateMode(settingsRes.electricity_rate_mode);
        setFlatRate(settingsRes.flat_rate_per_kwh_thb);
        setTouOnPeak(settingsRes.tou_on_peak_rate_per_kwh_thb);
        setTouOffPeak(settingsRes.tou_off_peak_rate_per_kwh_thb);
        setWaterRate(settingsRes.water_rate_per_m3_thb);
      }
      setMachines(machinesRes);
      setHoldingSlots(slotsRes);
      setCompletedBookings(recentBookingsRes.filter((b) => b.status === "WASH_COMPLETED"));
      setActiveBookings(
        recentBookingsRes.filter((b) => b.status === "RESERVED" || b.status === "CHECKED_IN")
      );
      setMaintenanceLogs(maintenanceLogsRes);
      setAuditLogs(auditLogsRes);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Unable to load owner dashboard data";
      setError(msg);
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadDashboard(false);
  }, [loadDashboard]);

  const handleLiveTelemetry = useCallback((record: TelemetryRecordOut) => {
    setLiveTelemetryByMachine((prev) => ({
      ...prev,
      [record.meta.machine_id]: record,
    }));
  }, []);

  const wsStatus = useLiveUpdates(
    () => {
      void loadDashboard(true);
    },
    ["change_stream"],
    handleLiveTelemetry
  );

  const emptySlots = holdingSlots.filter((s) => s.status === "EMPTY");
  const defaultEmptySlotCode = emptySlots[0]?.slot_code ?? "";

  async function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusyKey("settings");
    setError(null);
    setActionMessage(null);
    try {
      const updated = await updateStoreSettings({
        electricity_rate_mode: rateMode,
        flat_rate_per_kwh_thb: flatRate,
        tou_on_peak_rate_per_kwh_thb: touOnPeak,
        tou_off_peak_rate_per_kwh_thb: touOffPeak,
        water_rate_per_m3_thb: waterRate,
      });
      setStoreSettings(updated);
      setActionMessage(
        `บันทึกอัตราค่าไฟ/น้ำสำเร็จ (โหมด ${updated.electricity_rate_mode} · ค่าน้ำ ${formatDecimal(updated.water_rate_per_m3_thb, 2)} บาท/ลบ.ม.)`
      );
      await loadDashboard(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to save store settings";
      setError(msg);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSeedHistory(regenerate: boolean) {
    setBusyKey("seed");
    setError(null);
    setActionMessage(null);
    try {
      const res = await seedHistoricalDemo({
        days: seedDays,
        clear_existing_demo: regenerate,
        include_weather_patterns: true,
      });
      if (res.skipped_existing) {
        setActionMessage("มีชุดข้อมูลพยากรณ์เดิมอยู่แล้ว");
      } else {
        setActionMessage(
          `สร้างข้อมูลพยากรณ์ย้อนหลัง ${res.days_generated} วันสำเร็จ (+${res.bookings_inserted} bookings, +${res.cycle_logs_inserted} บันทึกรอบใช้งานเครื่อง, +${res.telemetry_inserted} telemetry และซิงก์ cycle_count แล้ว)`
        );
      }
      await loadDashboard(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to seed historical data";
      setError(msg);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMoveToHolding(booking: BookingOut) {
    const chosenSlot = selectedSlotByBooking[booking.id] ?? defaultEmptySlotCode;
    if (!chosenSlot) {
      return;
    }
    setBusyKey(booking.id);
    setError(null);
    setActionMessage(null);
    setIssuedPin(null);
    try {
      const res = await assignHoldingSlot({ booking_id: booking.id, slot_code: chosenSlot });
      setActionMessage(
        `ย้าย ${booking.booking_code} เข้าช่อง ${res.slot.slot_code} (${res.slot.slot_type}) และคืนเครื่อง ${booking.machine_code} เป็น AVAILABLE เรียบร้อย`
      );
      if (res.one_time_pin) {
        setIssuedPin({
          slotCode: res.slot.slot_code,
          bookingCode: booking.booking_code,
          pin: res.one_time_pin,
        });
      }
      await loadDashboard(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to transfer laundry to holding slot";
      setError(msg);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUnloadOwnerMachine(machine: MachineOut) {
    setBusyKey(`unload-${machine.id}`);
    setError(null);
    setActionMessage(null);
    try {
      const res = await unloadMachine(machine.id);
      setActionMessage(
        `เปิดประตูเอาผ้าออกจากตู้ ${res.machine.code} แล้ว — สถานะกลับเป็นปกติ (${res.machine.status})`
      );
      await loadDashboard(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to unload machine";
      setError(msg);
    } finally {
      setBusyKey(null);
    }
  }

  function handleJumpToMaintenance(machineId: string) {
    setSelectedMaintenanceMachineId(machineId);
    const el = document.getElementById("maintenance-panel");
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function handleRecordMaintenance(
    machineId: string,
    payload: MaintenanceRecordCreate
  ): Promise<boolean> {
    setBusyKey("maintenance");
    setError(null);
    setActionMessage(null);
    try {
      const res = await recordMachineMaintenance(machineId, payload);
      setActionMessage(
        `บันทึกการซ่อมบำรุงตู้ ${res.machine.code} (${res.log.maintenance_type}) สำเร็จ — รอบดูแลรักษารีเซ็ตเป็น ${res.machine.cycles_since_maintenance}/${res.machine.maintenance_threshold_cycles} (คงยอดสะสมรวม ${res.machine.cycle_count} รอบ)`
      );
      await loadDashboard(true);
      return true;
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to record machine maintenance";
      setError(msg);
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleExportCsv(
    kind: CsvReportKind,
    options?: { days?: number; source?: CycleSource; months?: number }
  ) {
    setBusyKey(`export-${kind}`);
    setError(null);
    setActionMessage(null);
    try {
      const filename = await downloadAnalyticsCsv(kind, options);
      setActionMessage(`ดาวน์โหลดรายงานบัญชี ${filename} (UTF-8 BOM สำหรับ Excel) สำเร็จแล้ว`);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to export CSV report";
      setError(msg);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReleaseSlot(slot: HoldingSlotOut, manualOverride: boolean) {
    setBusyKey(slot.slot_code);
    setError(null);
    setActionMessage(null);
    try {
      await releaseHoldingSlot(slot.slot_code, { manual_override: manualOverride });
      setActionMessage(
        manualOverride
          ? `ปลดล็อกช่อง ${slot.slot_code} ด้วย Manual Override สำเร็จ`
          : `ยืนยันรับผ้าคืนจากตะกร้า ${slot.slot_code} สำเร็จ`
      );
      await loadDashboard(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to release holding slot";
      setError(msg);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleMachineStatus(machine: MachineOut, nextStatus: MachineStatus) {
    setBusyKey(`status-${machine.id}`);
    setError(null);
    setActionMessage(null);
    try {
      const updated = await updateMachine(machine.id, { status: nextStatus });
      setActionMessage(
        nextStatus === "MAINTENANCE"
          ? `ปิดเครื่อง ${updated.code} เข้าสู่โหมด MAINTENANCE ชั่วคราวแล้ว (ลง Audit Trail แล้ว)`
          : `เปิดใช้งานเครื่อง ${updated.code} กลับสู่สถานะ AVAILABLE เรียบร้อย`
      );
      await loadDashboard(true);
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to update machine status"
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateMachine(payload: MachineCreate): Promise<boolean> {
    setBusyKey("create-machine");
    setError(null);
    setActionMessage(null);
    try {
      const created = await createMachine(payload);
      setActionMessage(
        `เพิ่มเครื่องใหม่ ${created.code} (${created.machine_type} ${created.capacity_kg} kg) สำเร็จแล้ว`
      );
      await loadDashboard(true);
      return true;
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to create machine"
      );
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateHoldingSlot(payload: HoldingSlotCreate): Promise<boolean> {
    setBusyKey("create-slot");
    setError(null);
    setActionMessage(null);
    try {
      const created = await createHoldingSlot(payload);
      setActionMessage(
        `เพิ่มช่องพักผ้า ${created.slot_code} (${created.slot_type} · ${created.zone}) สำเร็จแล้ว`
      );
      await loadDashboard(true);
      return true;
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to create holding slot"
      );
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleOwnerCancelBooking(booking: BookingOut) {
    setBusyKey(`cancel-${booking.id}`);
    setError(null);
    setActionMessage(null);
    try {
      const cancelled = await ownerCancelBooking(booking.id);
      setActionMessage(
        `ยกเลิกคิวจอง ${cancelled.booking_code} (ตู้ ${cancelled.machine_code}) และบันทึก Audit Trail เรียบร้อยแล้ว`
      );
      await loadDashboard(true);
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to cancel booking"
      );
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <AppShell
      title="Owner Operations & NoSQL Analytics"
      subtitle="แดชบอร์ดเจ้าของร้าน — $facet Aggregation, 2-Tier Utility Margin (FLAT/TOU), Graceful Turnover และ Baseline Statistical Forecast"
    >
      {gateLocked ? (
        <OwnerPinGate
          enforceOwnerAuth={ownerAuth?.enforce_owner_auth ?? false}
          onUnlocked={() => {
            setGateLocked(false);
            void loadDashboard(true);
          }}
        />
      ) : (
        <>
          {/* Top Status & Quick Action Bar */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <LiveClockBadge />
              <LiveWeatherBadge />
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${
                  wsStatus === "connected"
                    ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30"
                    : "bg-white/[0.05] text-slate-400 ring-white/10"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    wsStatus === "connected" ? "bg-emerald-400 sf-led-blinking" : "bg-slate-500"
                  }`}
                />
                {wsStatus === "connected" ? "Live Change Streams WS" : "WS Offline"}
              </span>
              <p className="text-xs tabular-nums text-slate-400">
                {summary ? `Snapshot: ${formatDateTime(summary.generated_at)}` : "Waiting for API..."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setStoredOwnerPasscode(null);
                  setGateLocked(true);
                }}
                className="rounded-xl border border-violet-400/30 bg-violet-500/12 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/20"
              >
                {ownerAuth?.enforce_owner_auth ? "ล็อกหน้าจอ (Strict PIN)" : "ทดสอบล็อก PIN (1234)"}
              </button>
              <select
                aria-label="Synthetic history window days"
                value={seedDays}
                onChange={(e) => setSeedDays(Number.parseInt(e.target.value, 10) || 60)}
                className="sf-input rounded-xl px-2.5 py-1.5 text-xs font-semibold"
              >
                <option value={30}>30 วัน (1 เดือน)</option>
                <option value={60}>60 วัน (2 เดือน)</option>
                <option value={90}>90 วัน (3 เดือน · แนะนำ)</option>
              </select>
              <button
                type="button"
                disabled={busyKey === "seed"}
                onClick={() => void handleSeedHistory(true)}
                className="rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_6px_18px_-6px_rgba(34,211,238,0.5)] transition hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-50"
              >
                {busyKey === "seed"
                  ? `กำลังสร้างข้อมูล ${seedDays} วัน...`
                  : `สร้างข้อมูลพยากรณ์ (${seedDays} วัน)`}
              </button>
              <button
                type="button"
                onClick={() => void loadDashboard(false)}
                className="rounded-xl border border-white/12 bg-white/[0.04] px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/[0.09]"
              >
                Refresh
              </button>
            </div>
          </div>

          {actionMessage ? (
            <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-3 text-xs font-medium text-emerald-200">
              {actionMessage}
            </div>
          ) : null}

          {issuedPin ? (
            <div className="mb-4 rounded-2xl border border-violet-400/40 bg-violet-500/15 px-4 py-3.5 text-xs text-violet-100 shadow-[0_0_24px_-8px_rgba(139,92,246,0.5)]">
              <p className="flex flex-wrap items-center gap-2 font-bold">
                <span>
                  One-Time LOCKER PIN สำหรับ {issuedPin.bookingCode} (ช่อง {issuedPin.slotCode}):
                </span>
                <span className="rounded-lg border border-violet-300/40 bg-[#09090f]/80 px-3 py-1 font-mono text-base tabular-nums tracking-[0.25em] text-cyan-200">
                  {issuedPin.pin}
                </span>
              </p>
              <p className="mt-1.5 text-[11px] text-violet-200/80">
                ระบบเก็บเฉพาะ salted PBKDF2 `pin_hash` ใน MongoDB และแสดง PIN นี้ครั้งเดียวเพื่อส่งให้ลูกค้า
              </p>
            </div>
          ) : null}

          {loading ? (
            <div className="sf-glass rounded-2xl p-8 text-center text-sm text-slate-400">
              Loading analytics, store tariffs, fleet status, and baseline forecast...
            </div>
          ) : error && !summary ? (
            <EmptyState
              tone="error"
              title="Owner Dashboard API Error"
              description={error}
              onRetry={() => void loadDashboard(false)}
            />
          ) : (
            <div className="space-y-6">
              {error ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
                  {error}
                </div>
              ) : null}

              {summary ? (
                <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <MetricCard
                    accent="emerald"
                    label="Machines Ready"
                    value={`${summary.available_machines} / ${summary.total_machines}`}
                    helper={`Active bookings: ${summary.active_bookings}`}
                  />
                  <MetricCard
                    accent="amber"
                    label="Graceful Turnover"
                    value={`${summary.holding_transfer_count} transfers`}
                    helper={
                      summary.avg_pickup_wait_minutes
                        ? `Avg wait: ${formatDecimal(summary.avg_pickup_wait_minutes, 1)} mins · Occupied: ${summary.occupied_holding_slots}`
                        : `Occupied slots: ${summary.occupied_holding_slots}`
                    }
                  />
                  <MetricCard
                    accent="cyan"
                    label="Gross Margin (Decimal128)"
                    value={formatThb(summary.gross_margin_thb)}
                    helper={`Rev ${formatThb(summary.gross_revenue_thb)} − Util ${formatThb(summary.actual_utility_cost_thb)}`}
                  />
                  <MetricCard
                    accent="violet"
                    label="Telemetry Points (24h)"
                    value={String(summary.telemetry_points_24h)}
                    helper={`Tariff mode: ${storeSettings?.electricity_rate_mode ?? "FLAT"}`}
                  />
                </section>
              ) : null}

              {machines.length > 0 ? (
                <section className="space-y-3">
                  <div>
                    <h2 className="text-base font-bold text-white">Live Shop Floor Monitor</h2>
                    <p className="text-xs text-slate-400">
                      ผังตู้จริงภายในร้านแยกโซนเครื่องซักและเครื่องอบ — อัปเดตสถานะสดผ่าน Change Streams
                    </p>
                  </div>
                  <ShopFloorBay
                    machines={machines}
                    telemetryByMachine={liveTelemetryByMachine}
                  />
                </section>
              ) : null}

              <GracefulTurnoverQueue
                completedBookings={completedBookings}
                emptySlots={emptySlots}
                gracePeriodMinutes={storeSettings?.holding_grace_period_minutes ?? 15}
                selectedSlotByBooking={selectedSlotByBooking}
                busyKey={busyKey}
                onSelectSlot={(bookingId, slotCode) =>
                  setSelectedSlotByBooking((prev) => ({ ...prev, [bookingId]: slotCode }))
                }
                onMoveToHolding={(booking) => void handleMoveToHolding(booking)}
              />

              <ActiveBookingsPanel
                activeBookings={activeBookings}
                busyKey={busyKey}
                onCancelBooking={(booking) => void handleOwnerCancelBooking(booking)}
              />

              <div className="grid gap-6 lg:grid-cols-3">
                <MachineFleetTable
                  machines={machines}
                  busyKey={busyKey}
                  onUnloadMachine={(machine) => void handleUnloadOwnerMachine(machine)}
                  onSelectForMaintenance={(machine) => handleJumpToMaintenance(machine.id)}
                  onToggleMachineStatus={(machine, nextStatus) =>
                    void handleToggleMachineStatus(machine, nextStatus)
                  }
                  onCreateMachine={handleCreateMachine}
                />
                <HoldingQueuePanel
                  holdingSlots={holdingSlots}
                  busyKey={busyKey}
                  onReleaseSlot={(slot, override) => void handleReleaseSlot(slot, override)}
                  onCreateSlot={handleCreateHoldingSlot}
                />
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                <TariffSettingsForm
                  rateMode={rateMode}
                  flatRate={flatRate}
                  touOnPeak={touOnPeak}
                  touOffPeak={touOffPeak}
                  waterRate={waterRate}
                  saving={busyKey === "settings"}
                  onChangeRateMode={setRateMode}
                  onChangeFlatRate={setFlatRate}
                  onChangeTouOnPeak={setTouOnPeak}
                  onChangeTouOffPeak={setTouOffPeak}
                  onChangeWaterRate={setWaterRate}
                  onSubmit={(e) => void handleSaveSettings(e)}
                />
                <TemperatureMarginChart tempAnalytics={tempAnalytics} />
              </div>

              <ExportReportBar
                busyKey={busyKey}
                onExportCsv={(kind, opts) => void handleExportCsv(kind, opts)}
              />

              {machineUsage ? <MachineUsageLedger machineUsage={machineUsage} /> : null}
              {forecast ? (
                <ForecastSection
                  forecast={forecast}
                  onQuickMaintenance={handleJumpToMaintenance}
                />
              ) : null}
              {machines.length > 0 ? (
                <MaintenancePanel
                  machines={machines}
                  logs={maintenanceLogs}
                  selectedMachineId={selectedMaintenanceMachineId}
                  submitting={busyKey === "maintenance"}
                  onSelectMachineId={setSelectedMaintenanceMachineId}
                  onSubmitMaintenance={handleRecordMaintenance}
                />
              ) : null}
              <AuditTrailPanel logs={auditLogs} />
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
