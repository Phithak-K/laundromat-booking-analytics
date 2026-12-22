"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { LiveClockBadge } from "@/components/LiveClockBadge";
import { MetricCard } from "@/components/MetricCard";
import { ShopFloorBay } from "@/components/ShopFloorBay";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  assignHoldingSlot,
  getAnalyticsForecast,
  getAnalyticsSummary,
  getMachineUsage,
  getRevenueByTemperature,
  getStoreSettings,
  listBookings,
  listHoldingSlots,
  listMachines,
  releaseHoldingSlot,
  seedHistoricalDemo,
  unloadMachine,
  updateStoreSettings,
} from "@/lib/api";
import {
  formatClockTime,
  formatDateTime,
  formatDecimal,
  formatThb,
  parseDecimalDisplay,
} from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  AnalyticsForecastOut,
  AnalyticsSummaryOut,
  BookingOut,
  CongestionLevel,
  CycleSource,
  ElectricityRateMode,
  HoldingSlotOut,
  MachineOut,
  MachineUsageSummaryOut,
  StoreSettingsOut,
  TelemetryRecordOut,
  TemperatureAnalyticsOut,
  WaterTemperature,
  WeatherCondition,
} from "@/types/domain";

interface IssuedPinNotice {
  slotCode: string;
  bookingCode: string;
  pin: string;
}

const CONGESTION_STYLES: Record<CongestionLevel, string> = {
  HIGH: "bg-rose-500/15 text-rose-200 ring-rose-400/35",
  MEDIUM: "bg-amber-500/15 text-amber-200 ring-amber-400/35",
  LOW: "bg-emerald-500/15 text-emerald-200 ring-emerald-400/35",
};

const TEMP_BAR_GRADIENT: Record<WaterTemperature, string> = {
  COLD: "from-cyan-400 to-sky-500",
  WARM: "from-amber-400 to-orange-500",
  HOT: "from-rose-400 to-orange-500",
};

const WEATHER_META: Record<WeatherCondition, { label: string; badgeClass: string }> = {
  SUNNY: { label: "แดดออก (SUNNY)", badgeClass: "bg-amber-500/15 text-amber-200 ring-amber-400/30" },
  CLOUDY: { label: "ครึ้ม (CLOUDY)", badgeClass: "bg-slate-400/15 text-slate-200 ring-slate-300/30" },
  RAINY: { label: "ฝนตก (RAINY)", badgeClass: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/35" },
};

const SOURCE_BADGE: Record<CycleSource, { label: string; cls: string }> = {
  BOOKING: { label: "BOOKING", cls: "bg-emerald-500/15 text-emerald-200 ring-emerald-400/30" },
  SIMULATOR: { label: "SIMULATOR", cls: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/30" },
  SYNTHETIC_HISTORY: { label: "SYNTHETIC", cls: "bg-violet-500/15 text-violet-200 ring-violet-400/30" },
};

export default function OwnerDashboardPage() {
  const [summary, setSummary] = useState<AnalyticsSummaryOut | null>(null);
  const [tempAnalytics, setTempAnalytics] = useState<TemperatureAnalyticsOut | null>(null);
  const [forecast, setForecast] = useState<AnalyticsForecastOut | null>(null);
  const [machineUsage, setMachineUsage] = useState<MachineUsageSummaryOut | null>(null);
  const [storeSettings, setStoreSettings] = useState<StoreSettingsOut | null>(null);
  const [seedDays, setSeedDays] = useState<number>(60);
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [liveTelemetryByMachine, setLiveTelemetryByMachine] = useState<
    Record<string, TelemetryRecordOut>
  >({});
  const [holdingSlots, setHoldingSlots] = useState<HoldingSlotOut[]>([]);
  const [completedBookings, setCompletedBookings] = useState<BookingOut[]>([]);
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
        machinesRes,
        slotsRes,
        washDoneRes,
      ] = await Promise.all([
        getAnalyticsSummary(),
        getRevenueByTemperature(),
        getAnalyticsForecast(90),
        getMachineUsage(20),
        getStoreSettings(),
        listMachines(),
        listHoldingSlots(),
        listBookings({ status: "WASH_COMPLETED", limit: 20 }),
      ]);
      setSummary(summaryRes);
      setTempAnalytics(tempRes);
      setForecast(forecastRes);
      setMachineUsage(usageRes);
      setStoreSettings(settingsRes);
      if (!silent) {
        setRateMode(settingsRes.electricity_rate_mode);
        setFlatRate(settingsRes.flat_rate_per_kwh_thb);
        setTouOnPeak(settingsRes.tou_on_peak_rate_per_kwh_thb);
        setTouOffPeak(settingsRes.tou_off_peak_rate_per_kwh_thb);
        setWaterRate(settingsRes.water_rate_per_m3_thb);
      }
      setMachines(machinesRes);
      setHoldingSlots(slotsRes);
      setCompletedBookings(washDoneRes);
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

  const maxTempRevenue =
    tempAnalytics?.items.reduce(
      (maxVal, item) => Math.max(maxVal, parseDecimalDisplay(item.gross_revenue_thb)),
      0
    ) ?? 0;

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
        setActionMessage(
          "มีชุดข้อมูลพยากรณ์เดิมอยู่แล้ว — กด 'สร้างชุดใหม่แทนที่' เพื่อสร้างประวัติย้อนหลังตามจำนวนวันที่เลือก"
        );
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
      const res = await assignHoldingSlot({
        booking_id: booking.id,
        slot_code: chosenSlot,
      });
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

  async function handleReleaseSlot(slot: HoldingSlotOut, manualOverride: boolean) {
    setBusyKey(slot.slot_code);
    setError(null);
    setActionMessage(null);
    try {
      await releaseHoldingSlot(slot.slot_code, {
        manual_override: manualOverride,
      });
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

  return (
    <AppShell
      title="Owner Operations & NoSQL Analytics"
      subtitle="แดชบอร์ดเจ้าของร้าน — $facet Aggregation, 2-Tier Utility Margin (FLAT/TOU), Graceful Turnover และ Baseline Statistical Forecast"
    >
      {/* Top Status & Quick Action Bar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <LiveClockBadge />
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
          onRetry={() => void loadDashboard()}
        />
      ) : (
        <div className="space-y-6">
          {error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
              {error}
            </div>
          ) : null}

          {/* KPI Row */}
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

          {/* Live Shop Floor Bay Monitor (Washer Zone + Dryer Zone) */}
          {machines.length > 0 ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-white">Live Shop Floor Monitor</h2>
                  <p className="text-xs text-slate-400">
                    ผังตู้จริงภายในร้านแยกโซนเครื่องซักและเครื่องอบ — อัปเดตสถานะสดผ่าน Change Streams
                  </p>
                </div>
              </div>
              <ShopFloorBay
                machines={machines}
                telemetryByMachine={liveTelemetryByMachine}
              />
            </section>
          ) : null}

          {/* Graceful Turnover Queue (WASH_COMPLETED -> BASKET / LOCKER Transaction) */}
          {completedBookings.length > 0 ? (
            <section className="rounded-2xl border border-violet-400/35 bg-violet-950/35 p-5">
              <h2 className="text-base font-bold text-white">
                Graceful Turnover — ผ้าซักเสร็จรอรับ{" "}
                <span className="tabular-nums text-violet-300">({completedBookings.length})</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-300">
                ย้ายผ้าเข้า `BASKET` (ค่าเริ่มต้น) หรือ `LOCKER` (ออก PIN 4 หลัก) ด้วย MongoDB Multi-Document Transaction เพื่อคืนเครื่องให้ว่างทันทีโดยไม่คิดค่าปรับ
              </p>

              <div className="mt-4 space-y-2.5">
                {completedBookings.map((booking) => {
                  const chosenSlot = selectedSlotByBooking[booking.id] ?? defaultEmptySlotCode;
                  return (
                    <div
                      key={booking.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#09090f]/70 p-3.5"
                    >
                      <div>
                        <p className="font-mono text-sm font-bold text-white">
                          {booking.booking_code} ·{" "}
                          <span className="text-cyan-300">{booking.machine_code}</span>
                        </p>
                        <p className="mt-0.5 text-xs tabular-nums text-slate-400">
                          ลูกค้า: {booking.customer_alias} · ซักเสร็จเมื่อ{" "}
                          {formatDateTime(booking.wash_completed_at ?? booking.updated_at)}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Select holding slot for ${booking.booking_code}`}
                          value={chosenSlot}
                          onChange={(e) =>
                            setSelectedSlotByBooking((prev) => ({
                              ...prev,
                              [booking.id]: e.target.value,
                            }))
                          }
                          disabled={emptySlots.length === 0}
                          className="sf-input rounded-lg px-2.5 py-1.5 text-xs"
                        >
                          {emptySlots.length === 0 ? (
                            <option value="">ไม่มีช่องว่าง</option>
                          ) : (
                            emptySlots.map((slot) => (
                              <option key={slot.id} value={slot.slot_code}>
                                {slot.slot_code} ({slot.slot_type} · {slot.zone})
                              </option>
                            ))
                          )}
                        </select>
                        <button
                          type="button"
                          disabled={busyKey === booking.id || !chosenSlot}
                          onClick={() => void handleMoveToHolding(booking)}
                          className="rounded-lg border border-violet-400/40 bg-violet-500/25 px-3 py-1.5 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/35 disabled:opacity-45"
                        >
                          ย้ายเข้าพักผ้า & คืนเครื่อง
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-3">
            {/* Machine Fleet Status with cycle_count */}
            <section className="sf-glass lg:col-span-2 rounded-2xl p-5">
              <h2 className="text-base font-bold text-white">Machine Fleet Status</h2>
              <p className="text-xs text-slate-400">
                เอกสารจาก `machines` พร้อมตัวนับรอบสะสม (`$inc` cycle_count) และเกณฑ์บำรุงรักษา
              </p>

              {machines.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No machines registered"
                    description="Seed starter machines or create one via POST /api/machines."
                  />
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="py-2.5 pr-3">Code</th>
                        <th className="py-2.5 pr-3">Type / Cap</th>
                        <th className="py-2.5 pr-3">Cycles</th>
                        <th className="py-2.5 pr-3">Base Price</th>
                        <th className="py-2.5 pr-3">Status</th>
                        <th className="py-2.5">Updated / Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {machines.map((machine) => {
                        const pct = Math.min(
                          100,
                          Math.round(
                            (machine.cycle_count / Math.max(1, machine.maintenance_threshold_cycles)) *
                              100
                          )
                        );
                        const nearMaintenance = pct >= 85;
                        return (
                          <tr key={machine.id} className="transition hover:bg-white/[0.025]">
                            <td className="py-3 pr-3 font-semibold text-white">
                              <span className="font-mono text-cyan-200">{machine.code}</span>
                              <div className="text-xs font-normal text-slate-400">
                                {machine.label}
                              </div>
                            </td>
                            <td className="py-3 pr-3 text-xs tabular-nums text-slate-300">
                              {machine.machine_type} · {machine.capacity_kg} kg
                            </td>
                            <td className="py-3 pr-3 text-xs tabular-nums">
                              <span
                                className={`font-semibold ${
                                  nearMaintenance ? "text-amber-300" : "text-slate-100"
                                }`}
                              >
                                {machine.cycle_count} / {machine.maintenance_threshold_cycles}
                              </span>
                              <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-white/10">
                                <div
                                  className={`h-full rounded-full ${
                                    nearMaintenance ? "bg-amber-400" : "bg-cyan-400"
                                  }`}
                                  style={{ width: `${Math.max(4, pct)}%` }}
                                />
                              </div>
                            </td>
                            <td className="py-3 pr-3 font-medium tabular-nums text-white">
                              {formatThb(machine.pricing.base_price_thb)}
                            </td>
                            <td className="py-3 pr-3">
                              <StatusBadge status={machine.status} />
                            </td>
                            <td className="py-3 text-xs tabular-nums text-slate-400">
                              {machine.status === "WASH_COMPLETED" ? (
                                <button
                                  type="button"
                                  disabled={busyKey === `unload-${machine.id}`}
                                  onClick={() => void handleUnloadOwnerMachine(machine)}
                                  className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                                >
                                  เอาผ้าออก → ว่าง
                                </button>
                              ) : (
                                formatDateTime(machine.updated_at)
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Virtual Holding Basket & Locker Queue */}
            <section className="sf-glass rounded-2xl p-5">
              <h2 className="text-base font-bold text-white">Holding Queue (Basket / Locker)</h2>
              <p className="text-xs text-slate-400">
                Polymorphic `holding_slots` (`BASKET` default · `LOCKER` PIN mode)
              </p>

              <div className="mt-4 space-y-2.5">
                {holdingSlots.length === 0 ? (
                  <EmptyState
                    title="No holding slots"
                    description="Create holding slots via POST /api/holding-slots."
                  />
                ) : (
                  holdingSlots.map((slot) => (
                    <div
                      key={slot.id}
                      className="space-y-2 rounded-xl border border-white/10 bg-white/[0.025] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <p className="font-mono text-sm font-semibold text-white">
                              {slot.slot_code}
                            </p>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
                                slot.slot_type === "LOCKER"
                                  ? "bg-violet-500/15 text-violet-200 ring-violet-400/30"
                                  : "bg-white/[0.06] text-slate-300 ring-white/15"
                              }`}
                            >
                              {slot.slot_type}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-400">
                            {slot.customer_alias ?? slot.zone}
                          </p>
                          {slot.slot_type === "LOCKER" && slot.has_pin ? (
                            <p className="mt-0.5 text-[11px] tabular-nums text-violet-300">
                              PIN active · expires {formatDateTime(slot.pin_expires_at)}
                            </p>
                          ) : null}
                        </div>
                        <StatusBadge status={slot.status} />
                      </div>

                      {slot.status === "OCCUPIED" ? (
                        <button
                          type="button"
                          disabled={busyKey === slot.slot_code}
                          onClick={() => void handleReleaseSlot(slot, slot.slot_type === "LOCKER")}
                          className="w-full rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/[0.1] disabled:opacity-50"
                        >
                          {slot.slot_type === "LOCKER"
                            ? "Owner Manual Override (ปลดล็อกตู้)"
                            : "ยืนยันส่งคืนผ้า (Release Basket)"}
                        </button>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          {/* Store Utility Tariff Config (FLAT vs TOU) + Revenue by Water Temp */}
          <div className="grid gap-6 lg:grid-cols-3">
            <form
              onSubmit={(e) => void handleSaveSettings(e)}
              className="sf-glass space-y-3.5 rounded-2xl p-5"
            >
              <div>
                <h2 className="text-base font-bold text-white">Utility Tariffs (`store_settings`)</h2>
                <p className="text-xs text-slate-400">
                  ปรับอัตราค่าไฟ (FLAT / TOU) และค่าน้ำประปาตามบิลจริง (`Decimal128`)
                </p>
              </div>

              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-1">
                {(["FLAT", "TOU"] as ElectricityRateMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setRateMode(mode)}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                      rateMode === mode
                        ? "bg-white/14 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {mode === "FLAT" ? "FLAT (คงที่)" : "TOU (Peak / Off-Peak)"}
                  </button>
                ))}
              </div>

              {rateMode === "FLAT" ? (
                <div>
                  <label htmlFor="tariff-flat" className="block text-xs font-semibold text-slate-300">
                    ค่าไฟคงที่ (บาท / kWh)
                  </label>
                  <input
                    id="tariff-flat"
                    type="text"
                    value={flatRate}
                    onChange={(e) => setFlatRate(e.target.value)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="tariff-onpeak"
                      className="block text-xs font-semibold text-slate-300"
                    >
                      On-Peak (จ.–ศ. 09–22)
                    </label>
                    <input
                      id="tariff-onpeak"
                      type="text"
                      value={touOnPeak}
                      onChange={(e) => setTouOnPeak(e.target.value)}
                      className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="tariff-offpeak"
                      className="block text-xs font-semibold text-slate-300"
                    >
                      Off-Peak (กลางคืน/ส.–อา.)
                    </label>
                    <input
                      id="tariff-offpeak"
                      type="text"
                      value={touOffPeak}
                      onChange={(e) => setTouOffPeak(e.target.value)}
                      className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                    />
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="tariff-water" className="block text-xs font-semibold text-slate-300">
                  ค่าน้ำประปา (บาท / ลบ.ม. = 1,000 ลิตร)
                </label>
                <input
                  id="tariff-water"
                  type="text"
                  value={waterRate}
                  onChange={(e) => setWaterRate(e.target.value)}
                  className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                />
              </div>

              <button
                type="submit"
                disabled={busyKey === "settings"}
                className="w-full rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-4 py-2.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                {busyKey === "settings" ? "Saving..." : "บันทึกอัตราค่าไฟ/น้ำ"}
              </button>
            </form>

            {/* Revenue vs Actual Utility Cost by Water Temperature */}
            <section className="sf-glass lg:col-span-2 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    Revenue vs. Actual Utility Cost & Gross Margin by Temperature
                  </h2>
                  <p className="text-xs text-slate-400">
                    เปรียบเทียบค่าไฟจริง (Telemetry kWh) + ค่าน้ำประเมิน แยกตาม `COLD` / `WARM` / `HOT`
                  </p>
                </div>
                <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-400/30">
                  Pipeline: {tempAnalytics?.pipeline_status ?? "live"}
                </span>
              </div>

              {tempAnalytics ? (
                <div className="mt-5 space-y-4">
                  {tempAnalytics.items.map((item) => {
                    const revenueNum = parseDecimalDisplay(item.gross_revenue_thb);
                    const widthPct =
                      maxTempRevenue > 0
                        ? Math.max(6, Math.round((revenueNum / maxTempRevenue) * 100))
                        : 4;

                    return (
                      <div key={item.water_temp} className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                          <span className="font-bold text-white">
                            {item.water_temp}{" "}
                            <span className="font-normal text-slate-400">
                              ({item.booking_count} cycles · {formatDecimal(item.actual_kwh, 2)} kWh)
                            </span>
                          </span>
                          <span className="text-slate-300">
                            Rev {formatThb(item.gross_revenue_thb)} − Util{" "}
                            {formatThb(item.actual_utility_cost_thb)} ={" "}
                            <strong className="text-emerald-300">
                              Gross Margin {formatThb(item.gross_margin_thb)}
                            </strong>
                          </span>
                        </div>
                        <div className="h-3 w-full overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className={`h-full rounded-full bg-gradient-to-r transition-all duration-300 ${TEMP_BAR_GRADIENT[item.water_temp]}`}
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  <p className="pt-1 text-xs text-slate-400">{tempAnalytics.todo_note}</p>
                </div>
              ) : null}
            </section>
          </div>

          {/* Machine Cycle Usage Ledger (`machine_cycle_logs`) */}
          {machineUsage ? (
            <section className="sf-glass space-y-5 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    บันทึกจำนวนรอบการใช้งานเครื่อง (`machine_cycle_logs`)
                  </h2>
                  <p className="text-xs tabular-nums text-slate-400">
                    Immutable Cycle Ledger สรุปจำนวนรอบใช้งานจริงแยกตามเครื่อง ที่มา (Booking / Simulator / Synthetic) และอุณหภูมิน้ำ — บันทึกแล้วทั้งหมด{" "}
                    <strong className="text-cyan-300">{machineUsage.total_logged_cycles}</strong> รอบ
                  </p>
                </div>
                <span className="rounded-full border border-cyan-400/30 bg-cyan-500/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-200">
                  GET /api/analytics/machine-usage
                </span>
              </div>

              {/* Per-machine Cycle Usage & Revenue/Margin Breakdown */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-3">เครื่อง</th>
                      <th className="py-2 pr-3">รอบสะสม</th>
                      <th className="py-2 pr-3">ที่มา (Book/Sim/Hist)</th>
                      <th className="py-2 pr-3">อุณหภูมิ (C/W/H)</th>
                      <th className="py-2 pr-3">ยอดหยอดรวม (เฉลี่ย/รอบ)</th>
                      <th className="py-2 pr-3">ต้นทุนน้ำ-ไฟ (kWh)</th>
                      <th className="py-2 pr-3">กำไรสุทธิต่อตู้</th>
                      <th className="py-2">ใช้งานล่าสุด</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {machineUsage.machines.map((item) => (
                      <tr key={item.machine_id} className="transition hover:bg-white/[0.025]">
                        <td className="py-2.5 pr-3">
                          <span className="font-mono font-bold text-cyan-200">
                            {item.machine_code}
                          </span>
                          <span className="ml-1.5 text-[11px] text-slate-400">
                            {item.machine_type} · {item.capacity_kg}kg
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 font-bold text-white">
                          {item.cycle_count} รอบ
                          <span className="ml-1 font-normal text-slate-400">
                            (log {item.logged_cycles})
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-300">
                          <span className="text-emerald-300">{item.booking_cycles}</span> /{" "}
                          <span className="text-cyan-300">{item.simulator_cycles}</span> /{" "}
                          <span className="text-violet-300">{item.synthetic_cycles}</span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-300">
                          <span className="text-cyan-300">{item.cold_cycles}</span> /{" "}
                          <span className="text-amber-300">{item.warm_cycles}</span> /{" "}
                          <span className="text-rose-300">{item.hot_cycles}</span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className="font-semibold text-white">
                            {formatThb(item.total_revenue_thb)}
                          </span>
                          <div className="text-[10px] text-slate-400">
                            เฉลี่ย {formatThb(item.avg_revenue_per_cycle_thb)} / รอบ
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-300">
                          <div>{formatThb(item.total_utility_cost_thb)}</div>
                          <div className="font-mono text-[10px] text-slate-400">
                            {formatDecimal(item.total_kwh, 2)} kWh
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 font-bold text-emerald-300">
                          {formatThb(item.total_gross_margin_thb)}
                        </td>
                        <td className="py-2.5 text-slate-400">
                          {formatDateTime(item.last_used_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Recent Cycle Ledger Entries */}
              {machineUsage.recent_logs.length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    ประวัติรอบล่าสุด ({machineUsage.recent_logs.length} รายการ)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-slate-500">
                          <th className="py-2 pr-2">รอบที่</th>
                          <th className="py-2 pr-2">เครื่อง / อุณหภูมิ</th>
                          <th className="py-2 pr-2">ที่มา / โหมด</th>
                          <th className="py-2 pr-2">หยอดจริง / ทอน</th>
                          <th className="py-2 pr-2">อากาศ</th>
                          <th className="py-2 pr-2">เวลาจริง (เริ่ม–จบ)</th>
                          <th className="py-2">กำไรสุทธิ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05]">
                        {machineUsage.recent_logs.slice(0, 10).map((log) => {
                          const srcBadge = SOURCE_BADGE[log.source];
                          const weatherMeta = WEATHER_META[log.weather_condition];
                          const changeVal = parseDecimalDisplay(log.change_returned_thb);
                          return (
                            <tr key={log.id} className="hover:bg-white/[0.02]">
                              <td className="py-2 pr-2 font-mono font-bold text-white">
                                #{log.cycle_number}
                              </td>
                              <td className="py-2 pr-2">
                                <span className="font-mono font-semibold text-cyan-200">
                                  {log.machine_code}
                                </span>{" "}
                                <span className="text-slate-400">· {log.water_temp}</span>
                              </td>
                              <td className="py-2 pr-2">
                                <span
                                  className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${srcBadge.cls}`}
                                >
                                  {srcBadge.label}
                                </span>
                                <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                                  {log.timing_mode}
                                </span>
                              </td>
                              <td className="py-2 pr-2">
                                <span className="font-semibold text-amber-200">
                                  {formatThb(log.amount_inserted_thb ?? log.revenue_thb)}
                                </span>
                                <span className="ml-1 text-[10px] text-slate-400">
                                  ({log.payment_method}
                                  {changeVal > 0
                                    ? ` · ทอน ${formatThb(log.change_returned_thb)}`
                                    : ""}
                                  )
                                </span>
                              </td>
                              <td className="py-2 pr-2">
                                <span
                                  className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${weatherMeta.badgeClass}`}
                                >
                                  {log.weather_condition}
                                </span>
                              </td>
                              <td className="py-2 pr-2 font-mono text-[11px] text-slate-300">
                                {formatClockTime(log.started_at)} → {formatClockTime(log.completed_at)}
                              </td>
                              <td className="py-2 font-semibold text-emerald-300">
                                {formatThb(log.gross_margin_thb)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  ยังไม่มีประวัติรอบใน `machine_cycle_logs` — ลองกด &quot;สร้างข้อมูลพยากรณ์ (60/90 วัน)&quot; ด้านบน หรือกดรันเครื่องใน /simulator เพื่อเริ่มเก็บข้อมูล
                </p>
              )}
            </section>
          ) : null}

          {/* Baseline Statistical Forecast Section */}
          {forecast ? (
            <section className="sf-glass space-y-5 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    Baseline Statistical Forecast (MongoDB Aggregation + NumPy)
                  </h2>
                  <p className="text-xs tabular-nums text-slate-400">
                    Weighted Moving Average + Day-of-Week Seasonality ± 1 SD จากข้อมูลย้อนหลัง{" "}
                    <strong className="text-cyan-300">{forecast.history_days_used} วัน</strong> (
                    <strong className="text-white">{forecast.total_cycles_analyzed} รอบ</strong> · `GET /api/analytics/forecast`)
                  </p>
                </div>
                <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
                  {forecast.method}
                </span>
              </div>

              <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200/90">
                <strong className="text-amber-200">Note:</strong> {forecast.caveat}
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                {/* 7-Day Revenue & Utility Trend */}
                <div className="lg:col-span-2 overflow-x-auto">
                  <h3 className="mb-2.5 text-sm font-bold text-white">
                    1. คาดการณ์รายได้และต้นทุนน้ำ-ไฟ 7 วันข้างหน้า
                  </h3>
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Projected Rev</th>
                        <th className="py-2 pr-3">Range (±1 SD)</th>
                        <th className="py-2 pr-3">Utility Cost</th>
                        <th className="py-2">Gross Margin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {forecast.next_7_days.map((day) => (
                        <tr key={day.date} className="transition hover:bg-white/[0.025]">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-slate-200">
                            {day.date}
                          </td>
                          <td className="py-2.5 pr-3 font-semibold text-white">
                            {formatThb(day.projected_revenue_thb)}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-400">
                            {formatThb(day.revenue_low_thb)} – {formatThb(day.revenue_high_thb)}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-300">
                            {formatThb(day.projected_utility_cost_thb)}
                          </td>
                          <td className="py-2.5 font-semibold text-emerald-300">
                            {formatThb(day.projected_gross_margin_thb)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Peak Hours + Maintenance Projections */}
                <div className="space-y-5">
                  <div>
                    <h3 className="mb-2.5 text-sm font-bold text-white">
                      2. ช่วงเวลาพีค (Peak-Hour Demand)
                    </h3>
                    {forecast.peak_hours.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        กด &quot;สร้างข้อมูลพยากรณ์ (60/90 วัน)&quot; ด้านบนเพื่อดูสถิติช่วงเวลาพีค
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {forecast.peak_hours.map((slot) => (
                          <span
                            key={`${slot.day_of_week}-${slot.hour}`}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold tabular-nums ring-1 ring-inset ${CONGESTION_STYLES[slot.congestion_level]}`}
                          >
                            <span>
                              {slot.day_label} {String(slot.hour).padStart(2, "0")}:00
                            </span>
                            <span className="opacity-75">
                              ({formatDecimal(slot.avg_bookings, 1)}/wk)
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="mb-2.5 text-sm font-bold text-white">
                      3. คาดการณ์รอบบำรุงรักษา (Maintenance)
                    </h3>
                    <div className="space-y-2">
                      {forecast.maintenance_projections.map((item) => (
                        <div
                          key={item.machine_code}
                          className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2.5 text-xs tabular-nums"
                        >
                          <div>
                            <p className="font-mono font-semibold text-white">
                              {item.machine_code}{" "}
                              <span className="font-sans font-normal text-slate-400">
                                ({item.cycle_count}/{item.maintenance_threshold_cycles})
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-400">
                              เฉลี่ย {formatDecimal(item.avg_cycles_per_day, 2)} รอบ/วัน
                            </p>
                          </div>
                          <span className="font-bold text-cyan-300">
                            {item.estimated_days_remaining !== null
                              ? `~${item.estimated_days_remaining} วัน`
                              : "—"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Weather Demand Impact Breakdown */}
              {forecast.weather_impact.length > 0 ? (
                <div className="border-t border-white/10 pt-4">
                  <h3 className="mb-3 text-sm font-bold text-white">
                    4. ผลกระทบสภาพอากาศต่อปริมาณการใช้งาน &amp; ยอดเครื่องอบผ้า (`machine_cycle_logs`)
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {forecast.weather_impact.map((w) => {
                      const meta = WEATHER_META[w.weather_condition];
                      return (
                        <div
                          key={w.weather_condition}
                          className="rounded-xl border border-white/10 bg-white/[0.025] p-3.5 text-xs tabular-nums"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            <span className="text-[11px] text-slate-400">{w.days_observed} วัน</span>
                          </div>
                          <div className="mt-3 grid grid-cols-2 gap-2">
                            <div>
                              <p className="text-[10px] text-slate-400">เฉลี่ยต่อวัน</p>
                              <p className="font-mono text-sm font-bold text-white">
                                {formatDecimal(w.avg_cycles_per_day, 1)} รอบ
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-slate-400">สัดส่วนเครื่องอบ</p>
                              <p className="font-mono text-sm font-bold text-orange-300">
                                {formatDecimal(w.dryer_share_pct, 1)}%
                              </p>
                            </div>
                          </div>
                          <p className="mt-2 border-t border-white/10 pt-2 text-[11px] text-slate-300">
                            รายได้เฉลี่ย:{" "}
                            <strong className="text-emerald-300">
                              {formatThb(w.avg_daily_revenue_thb)} / วัน
                            </strong>
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      )}
    </AppShell>
  );
}
