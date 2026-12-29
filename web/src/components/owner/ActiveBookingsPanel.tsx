"use client";

import { StatusBadge } from "@/components/StatusBadge";
import { formatDateTime, formatScheduleWindow, formatThb } from "@/lib/format";
import type { BookingOut } from "@/types/domain";

export interface ActiveBookingsPanelProps {
  activeBookings: BookingOut[];
  busyKey: string | null;
  onCancelBooking: (booking: BookingOut) => void;
}

export function ActiveBookingsPanel({
  activeBookings,
  busyKey,
  onCancelBooking,
}: ActiveBookingsPanelProps) {
  if (activeBookings.length === 0) {
    return null;
  }

  return (
    <section className="sf-glass rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">
            Active Reservations &amp; Scheduled Queue{" "}
            <span className="tabular-nums text-cyan-300">({activeBookings.length})</span>
          </h2>
          <p className="text-xs text-slate-400">
            คิวจองที่กำลังรอ Check-in หรือจองล่วงหน้า — เจ้าของร้านสามารถยกเลิกคิวที่ค้างได้ทันที (ลง Audit Trail อัตโนมัติ)
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-2.5">
        {activeBookings.map((booking) => {
          const canCancel =
            booking.status === "RESERVED" || booking.status === "CHECKED_IN";
          const isBusy = busyKey === `cancel-${booking.id}`;
          return (
            <div
              key={booking.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#09090f]/60 p-3.5 text-xs"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-white">
                    {booking.booking_code} ·{" "}
                    <span className="text-cyan-300">{booking.machine_code}</span>
                  </span>
                  <StatusBadge status={booking.status} />
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
                      booking.booking_mode === "SCHEDULED"
                        ? "bg-indigo-500/15 text-indigo-200 ring-indigo-400/35"
                        : "bg-cyan-500/12 text-cyan-200 ring-cyan-400/30"
                    }`}
                  >
                    {booking.booking_mode === "SCHEDULED" ? "จองล่วงหน้า" : "จองทันที (5 น.)"}
                  </span>
                  <span className="tabular-nums font-semibold text-slate-200">
                    {booking.water_temp} · {formatThb(booking.pricing_snapshot.total_thb)}
                  </span>
                </div>
                <p className="tabular-nums text-slate-400">
                  ลูกค้า: <strong className="text-slate-200">{booking.customer_alias}</strong>
                  {booking.booking_mode === "SCHEDULED" ? (
                    <>
                      {" "}
                      · ซัก{" "}
                      <span className="text-indigo-200">
                        {formatScheduleWindow(booking.wash_start_at, booking.wash_end_at)}
                      </span>
                      {booking.pickup_scheduled_at ? (
                        <> · นัดรับ {formatDateTime(booking.pickup_scheduled_at)}</>
                      ) : null}
                    </>
                  ) : booking.hold_expires_at ? (
                    <> · หมดสิทธิ์ถือคิว {formatDateTime(booking.hold_expires_at)}</>
                  ) : null}
                </p>
              </div>

              {canCancel ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onCancelBooking(booking)}
                  className="rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                >
                  {isBusy ? "กำลังยกเลิก..." : "ยกเลิกคิว (Owner)"}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
