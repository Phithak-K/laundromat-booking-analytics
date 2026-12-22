"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { MetricCard } from "@/components/MetricCard";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  assignHoldingSlot,
  getAnalyticsForecast,
  getAnalyticsSummary,
  getRevenueByTemperature,
  getStoreSettings,
  listBookings,
  listHoldingSlots,
  listMachines,
  releaseHoldingSlot,
  seedHistoricalDemo,
  updateStoreSettings,
} from "@/lib/api";
import {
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
  ElectricityRateMode,
  HoldingSlotOut,
  MachineOut,
  StoreSettingsOut,
  TemperatureAnalyticsOut,
} from "@/types/domain";

interface IssuedPinNotice {
  slotCode: string;
  bookingCode: string;
  pin: string;
}

const CONGESTION_STYLES: Record<CongestionLevel, string> = {
  HIGH: "bg-rose-50 text-rose-700 ring-rose-600/20",
  MEDIUM: "bg-amber-50 text-amber-800 ring-amber-600/20",
  LOW: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
};

export default function OwnerDashboardPage() {
  const [summary, setSummary] = useState<AnalyticsSummaryOut | null>(null);
  const [tempAnalytics, setTempAnalytics] = useState<TemperatureAnalyticsOut | null>(null);
  const [forecast, setForecast] = useState<AnalyticsForecastOut | null>(null);
  const [storeSettings, setStoreSettings] = useState<StoreSettingsOut | null>(null);
  const [machines, setMachines] = useState<MachineOut[]>([]);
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

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summaryRes, tempRes, forecastRes, settingsRes, machinesRes, slotsRes, washDoneRes] =
        await Promise.all([
          getAnalyticsSummary(),
          getRevenueByTemperature(),
          getAnalyticsForecast(30),
          getStoreSettings(),
          listMachines(),
          listHoldingSlots(),
          listBookings({ status: "WASH_COMPLETED", limit: 20 }),
        ]);
      setSummary(summaryRes);
      setTempAnalytics(tempRes);
      setForecast(forecastRes);
      setStoreSettings(settingsRes);
      setRateMode(settingsRes.electricity_rate_mode);
      setFlatRate(settingsRes.flat_rate_per_kwh_thb);
      setTouOnPeak(settingsRes.tou_on_peak_rate_per_kwh_thb);
      setTouOffPeak(settingsRes.tou_off_peak_rate_per_kwh_thb);
      setWaterRate(settingsRes.water_rate_per_m3_thb);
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
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const wsStatus = useLiveUpdates(() => {
    void loadDashboard();
  });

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

  async function handleSeedHistory() {
    setBusyKey("seed");
    setError(null);
    setActionMessage(null);
    try {
      const res = await seedHistoricalDemo({ days: 21, clear_existing_demo: false });
      if (res.skipped_existing) {
        setActionMessage("มีข้อมูลจำลองย้อนหลังอยู่แล้วใน MongoDB (ข้ามการเพิ่มซ้ำ)");
      } else {
        setActionMessage(
          `เติมข้อมูลย้อนหลัง ${res.days_generated} วันสำเร็จ (+${res.bookings_inserted} bookings, +${res.telemetry_inserted} Time-Series points)`
        );
      }
      await loadDashboard();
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
      await loadDashboard();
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
      await loadDashboard();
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
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              wsStatus === "connected"
                ? "bg-emerald-50 text-emerald-700"
                : "bg-slate-200 text-slate-600"
            }`}
          >
            {wsStatus === "connected" ? "Live Change Streams WS" : "WS Offline"}
          </span>
          <p className="text-xs text-slate-500">
            {summary ? `Snapshot at ${formatDateTime(summary.generated_at)}` : "Waiting for API..."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyKey === "seed"}
            onClick={() => void handleSeedHistory()}
            className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            {busyKey === "seed" ? "Seeding 21 days..." : "เติมข้อมูลเดโม่ 21 วัน"}
          </button>
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Refresh
          </button>
        </div>
      </div>

      {actionMessage ? (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          {actionMessage}
        </div>
      ) : null}

      {issuedPin ? (
        <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs text-indigo-900">
          <p className="font-bold">
            One-Time LOCKER PIN สำหรับ {issuedPin.bookingCode} (ช่อง {issuedPin.slotCode}):{" "}
            <span className="rounded bg-white px-2 py-0.5 font-mono text-base tracking-widest text-indigo-700">
              {issuedPin.pin}
            </span>
          </p>
          <p className="mt-1 text-[11px] opacity-80">
            ระบบเก็บเฉพาะ salted PBKDF2 `pin_hash` ใน MongoDB และแสดง PIN นี้ครั้งเดียวเพื่อส่งให้ลูกค้า
          </p>
        </div>
      ) : null}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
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
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
              {error}
            </div>
          ) : null}

          {/* KPI Row */}
          {summary ? (
            <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="Machines Ready"
                value={`${summary.available_machines} / ${summary.total_machines}`}
                helper={`Active bookings: ${summary.active_bookings}`}
              />
              <MetricCard
                label="Graceful Turnover"
                value={`${summary.holding_transfer_count} transfers`}
                helper={
                  summary.avg_pickup_wait_minutes
                    ? `Avg wait: ${formatDecimal(summary.avg_pickup_wait_minutes, 1)} mins · Occupied: ${summary.occupied_holding_slots}`
                    : `Occupied slots: ${summary.occupied_holding_slots}`
                }
              />
              <MetricCard
                label="Gross Margin (Decimal128)"
                value={formatThb(summary.gross_margin_thb)}
                helper={`Revenue ${formatThb(summary.gross_revenue_thb)} − Utility ${formatThb(summary.actual_utility_cost_thb)}`}
              />
              <MetricCard
                label="Telemetry Points (24h)"
                value={String(summary.telemetry_points_24h)}
                helper={`Tariff mode: ${storeSettings?.electricity_rate_mode ?? "FLAT"}`}
              />
            </section>
          ) : null}

          {/* Graceful Turnover Queue (WASH_COMPLETED -> BASKET / LOCKER Transaction) */}
          {completedBookings.length > 0 ? (
            <section className="rounded-2xl border border-violet-200 bg-violet-50/40 p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">
                Graceful Turnover — ผ้าซักเสร็จรอรับ ({completedBookings.length})
              </h2>
              <p className="text-xs text-slate-600">
                ย้ายผ้าเข้า `BASKET` (ค่าเริ่มต้น) หรือ `LOCKER` (ออก PIN 4 หลัก) ด้วย MongoDB Multi-Document Transaction เพื่อคืนเครื่องให้ว่างทันทีโดยไม่คิดค่าปรับ
              </p>

              <div className="mt-4 space-y-2.5">
                {completedBookings.map((booking) => {
                  const chosenSlot = selectedSlotByBooking[booking.id] ?? defaultEmptySlotCode;
                  return (
                    <div
                      key={booking.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-200 bg-white p-3.5"
                    >
                      <div>
                        <p className="text-sm font-bold text-slate-900">
                          {booking.booking_code} · เครื่อง {booking.machine_code}
                        </p>
                        <p className="text-xs text-slate-600">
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
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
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
                          className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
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
            <section className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">Machine Fleet Status</h2>
              <p className="text-xs text-slate-500">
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
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-2 pr-3">Code</th>
                        <th className="py-2 pr-3">Type / Cap</th>
                        <th className="py-2 pr-3">Cycles</th>
                        <th className="py-2 pr-3">Base Price</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2">Updated</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {machines.map((machine) => {
                        const nearMaintenance =
                          machine.cycle_count >=
                          Math.floor(machine.maintenance_threshold_cycles * 0.85);
                        return (
                          <tr key={machine.id}>
                            <td className="py-2.5 pr-3 font-semibold text-slate-900">
                              {machine.code}
                              <div className="text-xs font-normal text-slate-500">{machine.label}</div>
                            </td>
                            <td className="py-2.5 pr-3 text-xs text-slate-700">
                              {machine.machine_type} · {machine.capacity_kg} kg
                            </td>
                            <td className="py-2.5 pr-3 text-xs">
                              <span
                                className={`font-semibold ${
                                  nearMaintenance ? "text-amber-700" : "text-slate-900"
                                }`}
                              >
                                {machine.cycle_count} / {machine.maintenance_threshold_cycles}
                              </span>
                              {nearMaintenance ? (
                                <div className="text-[10px] font-medium text-amber-600">
                                  ใกล้รอบตรวจเช็ก
                                </div>
                              ) : null}
                            </td>
                            <td className="py-2.5 pr-3 font-medium text-slate-900">
                              {formatThb(machine.pricing.base_price_thb)}
                            </td>
                            <td className="py-2.5 pr-3">
                              <StatusBadge status={machine.status} />
                            </td>
                            <td className="py-2.5 text-xs text-slate-500">
                              {formatDateTime(machine.updated_at)}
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
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">Holding Queue (Basket / Locker)</h2>
              <p className="text-xs text-slate-500">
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
                    <div key={slot.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <p className="text-sm font-semibold text-slate-900">{slot.slot_code}</p>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                slot.slot_type === "LOCKER"
                                  ? "bg-indigo-50 text-indigo-700"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {slot.slot_type}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500">
                            {slot.customer_alias ?? slot.zone}
                          </p>
                          {slot.slot_type === "LOCKER" && slot.has_pin ? (
                            <p className="mt-0.5 text-[11px] text-indigo-700">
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
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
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
              className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div>
                <h2 className="text-base font-bold text-slate-900">Utility Tariffs (`store_settings`)</h2>
                <p className="text-xs text-slate-500">
                  ปรับอัตราค่าไฟ (FLAT / TOU) และค่าน้ำประปาตามบิลจริง (`Decimal128`)
                </p>
              </div>

              <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
                {(["FLAT", "TOU"] as ElectricityRateMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setRateMode(mode)}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                      rateMode === mode
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {mode === "FLAT" ? "FLAT (คงที่)" : "TOU (Peak / Off-Peak)"}
                  </button>
                ))}
              </div>

              {rateMode === "FLAT" ? (
                <div>
                  <label htmlFor="tariff-flat" className="block text-xs font-semibold text-slate-700">
                    ค่าไฟคงที่ (บาท / kWh)
                  </label>
                  <input
                    id="tariff-flat"
                    type="text"
                    value={flatRate}
                    onChange={(e) => setFlatRate(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="tariff-onpeak" className="block text-xs font-semibold text-slate-700">
                      On-Peak (จ.–ศ. 09–22)
                    </label>
                    <input
                      id="tariff-onpeak"
                      type="text"
                      value={touOnPeak}
                      onChange={(e) => setTouOnPeak(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="tariff-offpeak" className="block text-xs font-semibold text-slate-700">
                      Off-Peak (กลางคืน/ส.–อา.)
                    </label>
                    <input
                      id="tariff-offpeak"
                      type="text"
                      value={touOffPeak}
                      onChange={(e) => setTouOffPeak(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="tariff-water" className="block text-xs font-semibold text-slate-700">
                  ค่าน้ำประปา (บาท / ลบ.ม. = 1,000 ลิตร)
                </label>
                <input
                  id="tariff-water"
                  type="text"
                  value={waterRate}
                  onChange={(e) => setWaterRate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={busyKey === "settings"}
                className="w-full rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
              >
                {busyKey === "settings" ? "Saving..." : "บันทึกอัตราค่าไฟ/น้ำ"}
              </button>
            </form>

            {/* Revenue vs Actual Utility Cost by Water Temperature */}
            <section className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Revenue vs. Actual Utility Cost & Gross Margin by Temperature
                  </h2>
                  <p className="text-xs text-slate-500">
                    เปรียบเทียบค่าไฟจริง (Telemetry kWh) + ค่าน้ำประเมิน แยกตาม `COLD` / `WARM` / `HOT`
                  </p>
                </div>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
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
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-slate-900">
                            {item.water_temp} ({item.booking_count} cycles ·{" "}
                            {formatDecimal(item.actual_kwh, 2)} kWh)
                          </span>
                          <span className="text-slate-600">
                            Rev {formatThb(item.gross_revenue_thb)} − Utility{" "}
                            {formatThb(item.actual_utility_cost_thb)} ={" "}
                            <strong className="text-emerald-700">
                              Gross Margin {formatThb(item.gross_margin_thb)}
                            </strong>
                          </span>
                        </div>
                        <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full bg-sky-600 transition-all"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  <p className="pt-1 text-xs text-slate-500">{tempAnalytics.todo_note}</p>
                </div>
              ) : null}
            </section>
          </div>

          {/* Baseline Statistical Forecast Section */}
          {forecast ? (
            <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Baseline Statistical Forecast (MongoDB Aggregation + NumPy)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Weighted Moving Average ± 1 SD จากข้อมูลย้อนหลัง {forecast.history_days_used} วัน (`GET /api/analytics/forecast`)
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                  {forecast.method}
                </span>
              </div>

              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900">
                <strong>Note:</strong> {forecast.caveat}
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                {/* 7-Day Revenue & Utility Trend */}
                <div className="lg:col-span-2 overflow-x-auto">
                  <h3 className="mb-2 text-sm font-bold text-slate-900">
                    1. คาดการณ์รายได้และต้นทุนน้ำ-ไฟ 7 วันข้างหน้า
                  </h3>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 uppercase text-slate-500">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Projected Rev</th>
                        <th className="py-2 pr-3">Range (±1 SD)</th>
                        <th className="py-2 pr-3">Utility Cost</th>
                        <th className="py-2">Gross Margin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {forecast.next_7_days.map((day) => (
                        <tr key={day.date}>
                          <td className="py-2 pr-3 font-mono font-semibold text-slate-900">
                            {day.date}
                          </td>
                          <td className="py-2 pr-3 font-semibold text-slate-900">
                            {formatThb(day.projected_revenue_thb)}
                          </td>
                          <td className="py-2 pr-3 text-slate-500">
                            {formatThb(day.revenue_low_thb)} – {formatThb(day.revenue_high_thb)}
                          </td>
                          <td className="py-2 pr-3 text-slate-700">
                            {formatThb(day.projected_utility_cost_thb)}
                          </td>
                          <td className="py-2 font-semibold text-emerald-700">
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
                    <h3 className="mb-2 text-sm font-bold text-slate-900">
                      2. ช่วงเวลาพีค (Peak-Hour Demand)
                    </h3>
                    {forecast.peak_hours.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        กด &quot;เติมข้อมูลเดโม่ 21 วัน&quot; เพื่อดูสถิติช่วงเวลาพีค
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {forecast.peak_hours.map((slot) => (
                          <span
                            key={`${slot.day_of_week}-${slot.hour}`}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${CONGESTION_STYLES[slot.congestion_level]}`}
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
                    <h3 className="mb-2 text-sm font-bold text-slate-900">
                      3. คาดการณ์รอบบำรุงรักษา (Maintenance)
                    </h3>
                    <div className="space-y-2">
                      {forecast.maintenance_projections.map((item) => (
                        <div
                          key={item.machine_code}
                          className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-slate-900">
                              {item.machine_code} ({item.cycle_count}/
                              {item.maintenance_threshold_cycles})
                            </p>
                            <p className="text-[11px] text-slate-500">
                              เฉลี่ย {formatDecimal(item.avg_cycles_per_day, 2)} รอบ/วัน
                            </p>
                          </div>
                          <span className="font-bold text-sky-700">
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
            </section>
          ) : null}
        </div>
      )}
    </AppShell>
  );
}
