"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { ApiError, createBooking, listBookings, listMachines } from "@/lib/api";
import { formatDateTime, formatThb } from "@/lib/format";
import type { BookingOut, MachineOut, WaterTemperature } from "@/types/domain";

export default function CustomerBookPage() {
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [bookings, setBookings] = useState<BookingOut[]>([]);
  const [selectedMachineId, setSelectedMachineId] = useState<string>("");
  const [waterTemp, setWaterTemp] = useState<WaterTemperature>("COLD");
  const [customerAlias, setCustomerAlias] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [machineData, bookingData] = await Promise.all([
        listMachines(),
        listBookings({ limit: 10 }),
      ]);
      setMachines(machineData);
      setBookings(bookingData);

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

  const selectedMachine = machines.find((m) => m.id === selectedMachineId) ?? null;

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
      setFeedback(`สร้างตั๋วจอง ${created.booking_code} สำเร็จ (${formatThb(created.pricing_snapshot.total_thb)})`);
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

  return (
    <AppShell
      title="จองคิวเครื่องซัก / อบผ้า"
      subtitle="Mobile-first customer shell (max-w-md) — เรียก API จริงจาก FastAPI + MongoDB"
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

          {/* Machine List */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">1. เลือกเครื่องที่ว่าง</h2>
              <button
                type="button"
                onClick={() => void loadData()}
                className="text-xs font-semibold text-sky-700 hover:underline"
              >
                รีเฟรช
              </button>
            </div>

            {machines.length === 0 ? (
              <EmptyState
                title="No machines in MongoDB"
                description="Run startup seed or POST /api/machines to add washers and dryers."
              />
            ) : (
              <div className="space-y-2.5">
                {machines.map((machine) => {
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
                        </div>
                        <StatusBadge status={machine.status} />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Booking Form */}
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
          >
            <h2 className="text-sm font-bold text-slate-900">2. ตั้งค่าการจอง (Scaffold Contract)</h2>

            <div>
              <label htmlFor="customer-alias" className="block text-xs font-semibold text-slate-700">
                ชื่อเล่น / เบอร์โทรอ้างอิง
              </label>
              <input
                id="customer-alias"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={customerAlias}
                onChange={(e) => setCustomerAlias(e.target.value)}
                placeholder="เช่น คุณมิ้นท์ 08x-xxx"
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
                  return (
                    <button
                      key={temp}
                      type="button"
                      disabled={!supported}
                      onClick={() => setWaterTemp(temp)}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        active
                          ? "border-sky-600 bg-sky-600 text-white"
                          : supported
                            ? "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                            : "cursor-not-allowed border-slate-100 bg-slate-100 text-slate-400"
                      }`}
                    >
                      {temp}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || !selectedMachineId || !customerAlias.trim()}
              className="w-full rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "กำลังจองผ่าน /api/bookings..." : "ยืนยันการจองคิว"}
            </button>

            <p className="text-[11px] text-slate-500">
              TODO: เพิ่มตัวนับถอยหลัง Redis TTL 5 นาที, QR Check-in และ WebSocket real-time lock status
            </p>
          </form>

          {/* Recent Booking Tickets */}
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">ตั๋วจองล่าสุด ({bookings.length})</h2>
            {bookings.length === 0 ? (
              <EmptyState
                title="ยังไม่มีตั๋วจอง"
                description="เมื่อสร้างการจองใหม่ ระบบจะแสดงรายการตั๋วจองจาก MongoDB ที่นี่"
              />
            ) : (
              <div className="space-y-2.5">
                {bookings.map((booking) => (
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
                    <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs">
                      <span className="text-slate-500">{formatDateTime(booking.created_at)}</span>
                      <span className="font-bold text-slate-900">
                        {formatThb(booking.pricing_snapshot.total_thb)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
