"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  createBooking,
  listBookings,
  listHoldingSlots,
  listMachines,
  releaseHoldingSlot,
  transitionBooking,
} from "@/lib/api";
import { formatDateTime, formatThb, parseDecimalDisplay } from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  BookingOut,
  BookingStatus,
  HoldingSlotOut,
  MachineOut,
  MachineType,
  WaterTemperature,
} from "@/types/domain";

type MachineFilter = "ALL" | MachineType;

function formatCountdown(expiresIso: string | null, nowMs: number): string | null {
  if (!expiresIso) {
    return null;
  }
  const diffSec = Math.max(0, Math.floor((new Date(expiresIso).getTime() - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export default function CustomerBookPage() {
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [bookings, setBookings] = useState<BookingOut[]>([]);
  const [holdingSlots, setHoldingSlots] = useState<HoldingSlotOut[]>([]);
  const [filterType, setFilterType] = useState<MachineFilter>("ALL");
  const [selectedMachineId, setSelectedMachineId] = useState<string>("");
  const [waterTemp, setWaterTemp] = useState<WaterTemperature>("COLD");
  const [customerAlias, setCustomerAlias] = useState<string>("");
  const [pinBySlot, setPinBySlot] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [machineData, bookingData, slotData] = await Promise.all([
        listMachines(),
        listBookings({ limit: 15 }),
        listHoldingSlots(),
      ]);
      setMachines(machineData);
      setBookings(bookingData);
      setHoldingSlots(slotData);

      const firstAvailable = machineData.find((m) => m.status === "AVAILABLE");
      if (firstAvailable && !selectedMachineId) {
        setSelectedMachineId(firstAvailable.id);
        const defaultTemp = firstAvailable.supported_temps[0];
        if (defaultTemp) {
          setWaterTemp(defaultTemp);
        }
      }
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to fetch machines/bookings";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [selectedMachineId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const wsStatus = useLiveUpdates(() => {
    void loadData();
  });

  // 1-second timer for live 5-minute TTL hold countdown display
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const visibleMachines =
    filterType === "ALL"
      ? machines
      : machines.filter((m) => m.machine_type === filterType);

  const selectedMachine = machines.find((m) => m.id === selectedMachineId) ?? null;

  const slotByCode = new Map<string, HoldingSlotOut>(
    holdingSlots.map((slot) => [slot.slot_code, slot])
  );

  // Display-only preview matching backend Decimal pricing rules
  const previewBase = selectedMachine ? parseDecimalDisplay(selectedMachine.pricing.base_price_thb) : 0;
  const previewSurcharge = selectedMachine
    ? waterTemp === "HOT"
      ? parseDecimalDisplay(selectedMachine.pricing.hot_surcharge_thb)
      : waterTemp === "WARM"
        ? parseDecimalDisplay(selectedMachine.pricing.warm_surcharge_thb)
        : 0
    : 0;
  const previewTotal = (previewBase + previewSurcharge).toFixed(2);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedMachineId || !customerAlias.trim()) {
      return;
    }
    setSubmitting(true);
    setError(null);
    setFeedback(null);
    try {
      const created = await createBooking({
        machine_id: selectedMachineId,
        customer_alias: customerAlias.trim(),
        water_temp: waterTemp,
      });
      setFeedback(
        `จองคิว ${created.booking_code} สำเร็จ (${formatThb(created.pricing_snapshot.total_thb)}) — กรุณา Check-in ภายใน 5 นาที`
      );
      setCustomerAlias("");
      setSelectedMachineId("");
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to create booking";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransition(bookingId: string, targetStatus: BookingStatus, label: string) {
    setBusyBookingId(bookingId);
    setError(null);
    setFeedback(null);
    try {
      const updated = await transitionBooking(bookingId, { target_status: targetStatus });
      setFeedback(`${label}สำเร็จ — ${updated.booking_code} (${updated.status})`);
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to update booking";
      setError(msg);
    } finally {
      setBusyBookingId(null);
    }
  }

  async function handleHoldingPickup(booking: BookingOut, slot: HoldingSlotOut) {
    setBusyBookingId(booking.id);
    setError(null);
    setFeedback(null);
    try {
      const pinValue = slot.slot_type === "LOCKER" ? (pinBySlot[slot.slot_code] ?? "").trim() : undefined;
      await releaseHoldingSlot(slot.slot_code, {
        pin: pinValue || null,
        manual_override: false,
      });
      setFeedback(`รับผ้าคืนจากช่อง ${slot.slot_code} เรียบร้อย (${booking.booking_code} COMPLETED)`);
      setPinBySlot((prev) => ({ ...prev, [slot.slot_code]: "" }));
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to release holding slot";
      setError(msg);
    } finally {
      setBusyBookingId(null);
    }
  }

  return (
    <AppShell
      title="จองคิวเครื่องซัก / อบผ้า"
      subtitle="จองถือคิว 5 นาทีด้วย Redis TTL Lock + พรีวิวราคาก่อนยืนยัน + ควบคุมสถานะครบ Flow"
      maxWidthClass="max-w-md"
    >
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          Loading machines from /api/machines...
        </div>
      ) : error && machines.length === 0 ? (
        <EmptyState
          tone="error"
          title="Unable to load machines"
          description={error}
          onRetry={() => void loadData()}
        />
      ) : (
        <div className="space-y-6">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
              {error}
            </div>
          ) : null}

          {feedback ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
              {feedback}
            </div>
          ) : null}

          {/* Machine List + Type Filter */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">1. เลือกเครื่องที่ว่าง</h2>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    wsStatus === "connected"
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {wsStatus === "connected" ? "Live WS" : "Polling"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void loadData()}
                className="text-xs font-semibold text-sky-700 hover:underline"
              >
                รีเฟรช
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
              {(
                [
                  { value: "ALL", label: "ทั้งหมด" },
                  { value: "WASHER", label: "เครื่องซัก" },
                  { value: "DRYER", label: "เครื่องอบ" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => setFilterType(tab.value)}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                    filterType === tab.value
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {visibleMachines.length === 0 ? (
              <EmptyState
                title="ไม่พบเครื่องในหมวดนี้"
                description="ลองเลือกแท็บทั้งหมด หรือเพิ่มเครื่องใหม่ผ่าน POST /api/machines"
              />
            ) : (
              <div className="space-y-2.5">
                {visibleMachines.map((machine) => {
                  const isAvailable = machine.status === "AVAILABLE";
                  const isSelected = machine.id === selectedMachineId;
                  return (
                    <button
                      key={machine.id}
                      type="button"
                      disabled={!isAvailable}
                      onClick={() => {
                        setSelectedMachineId(machine.id);
                        const firstSupported = machine.supported_temps[0];
                        if (firstSupported && !machine.supported_temps.includes(waterTemp)) {
                          setWaterTemp(firstSupported);
                        }
                      }}
                      className={`w-full rounded-2xl border p-4 text-left transition ${
                        isSelected
                          ? "border-sky-600 bg-sky-50/70 ring-1 ring-sky-600"
                          : isAvailable
                            ? "border-slate-200 bg-white hover:border-slate-300"
                            : "cursor-not-allowed border-slate-200 bg-slate-100/80 opacity-65"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {machine.code} · {machine.label}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-600">
                            {machine.machine_type} · {machine.capacity_kg} kg · เริ่มต้น{" "}
                            {formatThb(machine.pricing.base_price_thb)}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            ผ่านการใช้งานแล้ว {machine.cycle_count} รอบ
                          </p>
                        </div>
                        <StatusBadge status={machine.status} />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Booking Form with Live Price Preview */}
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
          >
            <h2 className="text-sm font-bold text-slate-900">2. ยืนยันการจอง (ล็อกคิว 5 นาที)</h2>

            <div>
              <label htmlFor="customer-alias" className="block text-xs font-semibold text-slate-700">
                ชื่อเล่น / ข้อมูลอ้างอิง
              </label>
              <input
                id="customer-alias"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={customerAlias}
                onChange={(e) => setCustomerAlias(e.target.value)}
                placeholder="เช่น คุณมิ้นท์"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
              />
            </div>

            <div>
              <span className="block text-xs font-semibold text-slate-700">อุณหภูมิน้ำ</span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {(["COLD", "WARM", "HOT"] as WaterTemperature[]).map((temp) => {
                  const supported = selectedMachine
                    ? selectedMachine.supported_temps.includes(temp)
                    : true;
                  const active = waterTemp === temp;
                  const surchargeText =
                    selectedMachine && temp === "WARM"
                      ? ` +${formatThb(selectedMachine.pricing.warm_surcharge_thb)}`
                      : selectedMachine && temp === "HOT"
                        ? ` +${formatThb(selectedMachine.pricing.hot_surcharge_thb)}`
                        : "";
                  return (
                    <button
                      key={temp}
                      type="button"
                      disabled={!supported}
                      onClick={() => setWaterTemp(temp)}
                      className={`rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                        active
                          ? "border-sky-600 bg-sky-600 text-white"
                          : supported
                            ? "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                            : "cursor-not-allowed border-slate-100 bg-slate-100 text-slate-400"
                      }`}
                    >
                      <div>{temp}</div>
                      {surchargeText ? (
                        <div className="mt-0.5 text-[10px] opacity-80">{surchargeText}</div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedMachine ? (
              <div className="rounded-xl bg-slate-50 p-3 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>ค่าบริการฐาน ({selectedMachine.code})</span>
                  <span>{formatThb(selectedMachine.pricing.base_price_thb)}</span>
                </div>
                <div className="mt-1 flex justify-between text-slate-600">
                  <span>ส่วนต่างอุณหภูมิน้ำ ({waterTemp})</span>
                  <span>{formatThb(previewSurcharge.toFixed(2))}</span>
                </div>
                <div className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-sm font-bold text-slate-900">
                  <span>ยอดรวมสุทธิ (ไม่มีค่าปรับล่วงเวลา)</span>
                  <span>{formatThb(previewTotal)}</span>
                </div>
              </div>
            ) : null}

            <button
              type="submit"
              disabled={submitting || !selectedMachineId || !customerAlias.trim()}
              className="w-full rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "กำลังล็อกคิวผ่าน Redis + MongoDB..." : "จองคิว (ล็อกเครื่อง 5 นาที)"}
            </button>
          </form>

          {/* Booking Tickets with Interactive Actions */}
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">ตั๋วจองล่าสุด ({bookings.length})</h2>
            {bookings.length === 0 ? (
              <EmptyState
                title="ยังไม่มีตั๋วจอง"
                description="เมื่อสร้างการจองใหม่ ระบบจะแสดงตั๋วจองและปุ่มดำเนินการที่นี่"
              />
            ) : (
              <div className="space-y-3">
                {bookings.map((booking) => {
                  const isBusy = busyBookingId === booking.id;
                  const countdown =
                    booking.status === "RESERVED"
                      ? formatCountdown(booking.hold_expires_at, nowMs)
                      : null;
                  const holdingSlot = booking.holding_slot_code
                    ? slotByCode.get(booking.holding_slot_code) ?? null
                    : null;

                  return (
                    <div
                      key={booking.id}
                      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-slate-900">{booking.booking_code}</p>
                          <p className="text-xs text-slate-600">
                            {booking.machine_code} · {booking.water_temp} · {booking.customer_alias}
                          </p>
                        </div>
                        <StatusBadge status={booking.status} />
                      </div>

                      {countdown ? (
                        <div className="mt-2.5 flex items-center justify-between rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
                          <span>เหลือเวลา Check-in (Redis TTL)</span>
                          <span className="font-mono">{countdown}</span>
                        </div>
                      ) : null}

                      {/* State-based actions */}
                      {booking.status === "RESERVED" ? (
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "CHECKED_IN", "Check-in หน้าร้าน")
                            }
                            className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                          >
                            Check-in หน้าร้าน
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "CANCELLED", "ยกเลิกคิว")
                            }
                            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                          >
                            ยกเลิกคิว
                          </button>
                        </div>
                      ) : null}

                      {booking.status === "CHECKED_IN" ? (
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "RUNNING", "เริ่มรอบซัก")
                            }
                            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                          >
                            เริ่มซัก (Demo)
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "CANCELLED", "ยกเลิก")
                            }
                            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                          >
                            ยกเลิก
                          </button>
                        </div>
                      ) : null}

                      {booking.status === "RUNNING" ? (
                        <div className="mt-3">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "WASH_COMPLETED", "จำลองซักเสร็จ")
                            }
                            className="w-full rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
                          >
                            จำลองซักเสร็จ (Demo → +1 cycle_count)
                          </button>
                        </div>
                      ) : null}

                      {booking.status === "WASH_COMPLETED" ? (
                        <div className="mt-3 space-y-2">
                          <p className="text-[11px] text-slate-500">
                            ซักเสร็จแล้ว (Grace Period 15 นาที ไม่มีค่าปรับ — หากยังไม่มารับ พนักงานจะย้ายไปช่องพักผ้า)
                          </p>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "COMPLETED", "ยืนยันรับผ้าจากเครื่อง")
                            }
                            className="w-full rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            รับผ้าออกจากเครื่องแล้ว
                          </button>
                        </div>
                      ) : null}

                      {booking.status === "MOVED_TO_HOLDING" && holdingSlot ? (
                        <div className="mt-3 space-y-2 rounded-xl border border-orange-200 bg-orange-50/70 p-3">
                          <p className="text-xs font-semibold text-orange-900">
                            ผ้าถูกย้ายไปช่อง {holdingSlot.slot_code} ({holdingSlot.slot_type} ·{" "}
                            {holdingSlot.zone})
                          </p>
                          {holdingSlot.slot_type === "LOCKER" ? (
                            <div className="flex gap-2">
                              <input
                                type="text"
                                inputMode="numeric"
                                maxLength={4}
                                placeholder="PIN 4 หลัก"
                                value={pinBySlot[holdingSlot.slot_code] ?? ""}
                                onChange={(e) =>
                                  setPinBySlot((prev) => ({
                                    ...prev,
                                    [holdingSlot.slot_code]: e.target.value.replace(/\D/g, ""),
                                  }))
                                }
                                className="w-28 rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                              />
                              <button
                                type="button"
                                disabled={isBusy || (pinBySlot[holdingSlot.slot_code] ?? "").length !== 4}
                                onClick={() => void handleHoldingPickup(booking, holdingSlot)}
                                className="flex-1 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                              >
                                ปลดล็อก & รับผ้าคืน
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleHoldingPickup(booking, holdingSlot)}
                              className="w-full rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                            >
                              ยืนยันรับผ้าคืนจากตะกร้า {holdingSlot.slot_code}
                            </button>
                          )}
                        </div>
                      ) : null}

                      <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs">
                        <span className="text-slate-500">{formatDateTime(booking.created_at)}</span>
                        <span className="font-bold text-slate-900">
                          {formatThb(booking.pricing_snapshot.total_thb)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
