"use client";

import { useEffect, useState } from "react";

import { formatDateTime } from "@/lib/format";
import type { BookingOut, HoldingSlotOut } from "@/types/domain";

export interface GracefulTurnoverQueueProps {
  completedBookings: BookingOut[];
  emptySlots: HoldingSlotOut[];
  gracePeriodMinutes?: number;
  selectedSlotByBooking: Record<string, string>;
  busyKey: string | null;
  onSelectSlot: (bookingId: string, slotCode: string) => void;
  onMoveToHolding: (booking: BookingOut) => void;
}

interface GraceStatus {
  completedAtMs: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  isOverdue: boolean;
  isWarning: boolean;
}

function computeGraceStatus(
  booking: BookingOut,
  nowMs: number,
  gracePeriodMinutes: number
): GraceStatus {
  const iso = booking.wash_completed_at ?? booking.updated_at;
  const parsed = Date.parse(iso);
  const completedAtMs = Number.isNaN(parsed) ? nowMs : parsed;
  const elapsedMinutes = Math.max(0, Math.floor((nowMs - completedAtMs) / 60_000));
  const remainingMinutes = gracePeriodMinutes - elapsedMinutes;
  return {
    completedAtMs,
    elapsedMinutes,
    remainingMinutes,
    isOverdue: remainingMinutes <= 0,
    isWarning: remainingMinutes > 0 && remainingMinutes <= 5,
  };
}

export function GracefulTurnoverQueue({
  completedBookings,
  emptySlots,
  gracePeriodMinutes = 15,
  selectedSlotByBooking,
  busyKey,
  onSelectSlot,
  onMoveToHolding,
}: GracefulTurnoverQueueProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  if (completedBookings.length === 0) {
    return null;
  }

  const defaultEmptySlotCode = emptySlots[0]?.slot_code ?? "";
  const enriched = completedBookings
    .map((booking) => ({
      booking,
      grace: computeGraceStatus(booking, nowMs, gracePeriodMinutes),
    }))
    .sort((a, b) => {
      if (a.grace.isOverdue !== b.grace.isOverdue) {
        return a.grace.isOverdue ? -1 : 1;
      }
      return a.grace.completedAtMs - b.grace.completedAtMs;
    });

  const overdueCount = enriched.filter((item) => item.grace.isOverdue).length;

  return (
    <section
      className={`rounded-2xl border p-5 ${
        overdueCount > 0
          ? "border-rose-400/45 bg-gradient-to-br from-rose-950/35 via-violet-950/35 to-[#09090f]/80"
          : "border-violet-400/35 bg-violet-950/35"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-bold text-white">
            Graceful Turnover — ผ้าซักเสร็จรอรับ{" "}
            <span className="tabular-nums text-violet-300">({completedBookings.length})</span>
          </h2>
          {overdueCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/50 bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-bold text-rose-100">
              <span className="h-1.5 w-1.5 rounded-full bg-rose-400 sf-led-blinking" />
              เกินเวลาฟรี {gracePeriodMinutes} น. · {overdueCount} ตู้ (ควรย้ายเข้าช่องพัก)
            </span>
          ) : (
            <span className="rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200">
              ช่วงเวลาฟรี {gracePeriodMinutes} นาที · ไม่มีตู้เกินเวลา
            </span>
          )}
        </div>
      </div>

      <p className="mt-1 text-xs text-slate-300">
        ย้ายผ้าเข้า `BASKET` (ค่าเริ่มต้น) หรือ `LOCKER` (ออก PIN 4 หลัก) ด้วย MongoDB Multi-Document
        Transaction เพื่อคืนเครื่องให้ว่างทันทีโดยไม่คิดค่าปรับ
      </p>

      <div className="mt-4 space-y-2.5">
        {enriched.map(({ booking, grace }) => {
          const chosenSlot = selectedSlotByBooking[booking.id] ?? defaultEmptySlotCode;
          return (
            <div
              key={booking.id}
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                grace.isOverdue
                  ? "border-rose-400/45 bg-rose-950/30"
                  : grace.isWarning
                    ? "border-amber-400/40 bg-amber-950/20"
                    : "border-white/10 bg-[#09090f]/70"
              }`}
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-mono text-sm font-bold text-white">
                    {booking.booking_code} ·{" "}
                    <span className="text-cyan-300">{booking.machine_code}</span>
                  </p>
                  {grace.isOverdue ? (
                    <span className="rounded-full border border-rose-400/55 bg-rose-500/25 px-2 py-0.5 text-[10px] font-bold tabular-nums text-rose-100">
                      เกิน {gracePeriodMinutes} น. (ค้าง {grace.elapsedMinutes} น.) · ควรย้ายเข้าช่องพัก
                    </span>
                  ) : grace.isWarning ? (
                    <span className="rounded-full border border-amber-400/45 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold tabular-nums text-amber-100">
                      เหลือเวลาฟรี {grace.remainingMinutes} น. (ค้าง {grace.elapsedMinutes} น.)
                    </span>
                  ) : (
                    <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-emerald-200">
                      ช่วงเวลาฟรี · เหลือ {grace.remainingMinutes} น.
                    </span>
                  )}
                  {booking.booking_mode === "SCHEDULED" ? (
                    <span className="rounded-full border border-indigo-400/35 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                      จองล่วงหน้า
                    </span>
                  ) : null}
                  {booking.auto_hold_after_wash ? (
                    <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                      ลูกค้านัดรับทีหลัง · แนะนำย้ายเข้าพักผ้า
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs tabular-nums text-slate-400">
                  ลูกค้า: {booking.customer_alias} · ซักเสร็จเมื่อ{" "}
                  {formatDateTime(booking.wash_completed_at ?? booking.updated_at)}
                  {booking.pickup_scheduled_at ? (
                    <>
                      {" "}
                      · นัดรับผ้า:{" "}
                      <span className="font-semibold text-violet-200">
                        {formatDateTime(booking.pickup_scheduled_at)}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={`Select holding slot for ${booking.booking_code}`}
                  value={chosenSlot}
                  onChange={(e) => onSelectSlot(booking.id, e.target.value)}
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
                  onClick={() => onMoveToHolding(booking)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-45 ${
                    grace.isOverdue
                      ? "border-rose-400/55 bg-rose-500/30 text-rose-50 hover:bg-rose-500/40"
                      : "border-violet-400/40 bg-violet-500/25 text-violet-100 hover:bg-violet-500/35"
                  }`}
                >
                  ย้ายเข้าพักผ้า &amp; คืนเครื่อง
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
