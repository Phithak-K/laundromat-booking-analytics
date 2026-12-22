"use client";

import { formatDateTime } from "@/lib/format";
import type { BookingOut, HoldingSlotOut } from "@/types/domain";

export interface GracefulTurnoverQueueProps {
  completedBookings: BookingOut[];
  emptySlots: HoldingSlotOut[];
  selectedSlotByBooking: Record<string, string>;
  busyKey: string | null;
  onSelectSlot: (bookingId: string, slotCode: string) => void;
  onMoveToHolding: (booking: BookingOut) => void;
}

export function GracefulTurnoverQueue({
  completedBookings,
  emptySlots,
  selectedSlotByBooking,
  busyKey,
  onSelectSlot,
  onMoveToHolding,
}: GracefulTurnoverQueueProps) {
  if (completedBookings.length === 0) {
    return null;
  }

  const defaultEmptySlotCode = emptySlots[0]?.slot_code ?? "";

  return (
    <section className="rounded-2xl border border-violet-400/35 bg-violet-950/35 p-5">
      <h2 className="text-base font-bold text-white">
        Graceful Turnover — ผ้าซักเสร็จรอรับ{" "}
        <span className="tabular-nums text-violet-300">({completedBookings.length})</span>
      </h2>
      <p className="mt-0.5 text-xs text-slate-300">
        ย้ายผ้าเข้า `BASKET` (ค่าเริ่มต้น) หรือ `LOCKER` (ออก PIN 4 หลัก) ด้วย MongoDB Multi-Document
        Transaction เพื่อคืนเครื่องให้ว่างทันทีโดยไม่คิดค่าปรับ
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
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-mono text-sm font-bold text-white">
                    {booking.booking_code} ·{" "}
                    <span className="text-cyan-300">{booking.machine_code}</span>
                  </p>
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
                  className="rounded-lg border border-violet-400/40 bg-violet-500/25 px-3 py-1.5 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/35 disabled:opacity-45"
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
