"use client";

import { CoinAcceptor } from "@/components/CoinAcceptor";
import { CycleCountdown } from "@/components/CycleCountdown";
import { HoldCountdown } from "@/components/HoldCountdown";
import { StatusBadge } from "@/components/StatusBadge";
import {
  formatDateTime,
  formatScheduleWindow,
  formatThb,
  parseDecimalDisplay,
} from "@/lib/format";
import type {
  ActiveCycleInfo,
  BookingOut,
  BookingStatus,
  CycleTimingMode,
  HoldingSlotOut,
  PaymentMethod,
} from "@/types/domain";

export interface BookingTicketCardProps {
  booking: BookingOut;
  isBusy: boolean;
  holdingSlot: HoldingSlotOut | null;
  activeCycle: ActiveCycleInfo | undefined;
  insertedThb: number;
  paymentMethod: PaymentMethod;
  timingMode: CycleTimingMode;
  lockerPin: string;
  onChangePaymentMethod: (method: PaymentMethod) => void;
  onInsertAmount: (amount: number) => void;
  onExactInsert: () => void;
  onRefund: () => void;
  onChangeTimingMode: (mode: CycleTimingMode) => void;
  onChangeLockerPin: (pin: string) => void;
  onTransition: (bookingId: string, targetStatus: BookingStatus, label: string) => void;
  onPayAndStart: (booking: BookingOut) => void;
  onUnloadMachine: (booking: BookingOut) => void;
  onHoldingPickup: (booking: BookingOut, slot: HoldingSlotOut) => void;
}

export function BookingTicketCard({
  booking,
  isBusy,
  holdingSlot,
  activeCycle,
  insertedThb,
  paymentMethod,
  timingMode,
  lockerPin,
  onChangePaymentMethod,
  onInsertAmount,
  onExactInsert,
  onRefund,
  onChangeTimingMode,
  onChangeLockerPin,
  onTransition,
  onPayAndStart,
  onUnloadMachine,
  onHoldingPickup,
}: BookingTicketCardProps) {
  const requiredThb = parseDecimalDisplay(booking.pricing_snapshot.total_thb);

  return (
    <div className="sf-glass rounded-2xl p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="font-mono text-sm font-bold text-white">{booking.booking_code}</p>
            {booking.booking_mode === "SCHEDULED" ? (
              <span className="rounded-full border border-indigo-400/40 bg-indigo-500/18 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                จองล่วงหน้า
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            <span className="font-semibold text-slate-200">{booking.machine_code}</span> ·{" "}
            {booking.water_temp} · {booking.customer_alias}
          </p>
        </div>
        <StatusBadge status={booking.status} />
      </div>

      {booking.wash_start_at && booking.wash_end_at ? (
        <div className="mt-2.5 space-y-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-400">ช่วงเวลาซัก:</span>
            <span className="font-semibold text-cyan-200">
              {formatScheduleWindow(booking.wash_start_at, booking.wash_end_at)}
            </span>
          </div>
          {booking.pickup_scheduled_at ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">เวลานัดรับผ้า:</span>
              <span className="font-semibold text-violet-200">
                {formatDateTime(booking.pickup_scheduled_at)}
              </span>
            </div>
          ) : null}
          {booking.auto_hold_after_wash ? (
            <p className="pt-1 text-[10px] font-semibold text-violet-300">
              ✓ ฝากพักผ้าฟรีอัตโนมัติ (BASKET/LOCKER ไม่มีค่าปรับล่วงเวลา)
            </p>
          ) : null}
        </div>
      ) : null}

      {booking.status === "RESERVED" ? (
        booking.booking_mode === "SCHEDULED" ? (
          <div className="mt-2.5 rounded-xl border border-indigo-400/30 bg-indigo-500/12 px-3 py-2 text-[11px] tabular-nums text-indigo-200">
            คิวล่วงหน้า — กรุณา Check-in หน้าร้านก่อน{" "}
            <strong className="text-white">{formatDateTime(booking.hold_expires_at)}</strong>
          </div>
        ) : (
          <HoldCountdown expiresAt={booking.hold_expires_at} />
        )
      ) : null}

      {/* State-based actions */}
      {booking.status === "RESERVED" ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onTransition(booking.id, "CHECKED_IN", "Check-in หน้าร้าน")}
            className="rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-3 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30 disabled:opacity-50"
          >
            Check-in หน้าร้าน
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onTransition(booking.id, "CANCELLED", "ยกเลิกคิว")}
            className="rounded-xl border border-rose-400/30 bg-rose-500/12 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
          >
            ยกเลิกคิว
          </button>
        </div>
      ) : null}

      {booking.status === "CHECKED_IN" ? (
        <div className="mt-3 space-y-2.5">
          <CoinAcceptor
            compact
            requiredThb={requiredThb}
            insertedThb={insertedThb}
            paymentMethod={paymentMethod}
            onChangePaymentMethod={onChangePaymentMethod}
            onInsertAmount={onInsertAmount}
            onExactInsert={onExactInsert}
            onRefund={onRefund}
            disabled={isBusy}
          />

          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#09090f]/70 p-1 text-[11px]">
            <button
              type="button"
              onClick={() => onChangeTimingMode("DEMO")}
              className={`rounded-lg py-1.5 font-semibold transition ${
                timingMode === "DEMO"
                  ? "bg-violet-500/25 text-violet-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              เดโม่เร็ว (~10 วิ)
            </button>
            <button
              type="button"
              onClick={() => onChangeTimingMode("REALTIME")}
              className={`rounded-lg py-1.5 font-semibold transition ${
                timingMode === "REALTIME"
                  ? "bg-emerald-500/25 text-emerald-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              เวลาจริง (30 น.)
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={isBusy || insertedThb < requiredThb}
              onClick={() => onPayAndStart(booking)}
              className="rounded-xl border border-indigo-400/40 bg-indigo-500/25 px-3 py-2 text-xs font-semibold text-indigo-100 transition hover:bg-indigo-500/35 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {insertedThb >= requiredThb ? "ชำระเงิน & เริ่มซัก ✓" : "หยอดเหรียญให้ครบก่อน"}
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onTransition(booking.id, "CANCELLED", "ยกเลิก")}
              className="rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/[0.09] disabled:opacity-50"
            >
              ยกเลิก
            </button>
          </div>
        </div>
      ) : null}

      {booking.status === "RUNNING" ? (
        <div className="mt-3 space-y-2">
          {activeCycle ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/35 bg-cyan-500/10 px-3 py-2 text-xs">
              <span className="font-semibold text-cyan-200">กำลังทำงานอัตโนมัติ:</span>
              <CycleCountdown
                estimatedFinishAt={activeCycle.estimated_finish_at}
                durationSecondsTotal={activeCycle.duration_seconds_total}
                mode={activeCycle.mode}
              />
            </div>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onTransition(booking.id, "WASH_COMPLETED", "จำลองซักเสร็จ")}
              className="w-full rounded-xl border border-violet-400/40 bg-violet-500/20 px-3 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/30 disabled:opacity-50"
            >
              จำลองซักเสร็จ (Manual → +1 cycle_count)
            </button>
          )}
        </div>
      ) : null}

      {booking.status === "WASH_COMPLETED" ? (
        <div className="mt-3 space-y-2">
          <p className="text-[11px] text-slate-400">
            ซักเสร็จแล้ว (Grace Period 15 นาที ไม่มีค่าปรับ — เปิดประตูเอาผ้าออกเพื่อให้เครื่องกลับเป็น
            AVAILABLE)
          </p>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onUnloadMachine(booking)}
            className="w-full rounded-xl border border-emerald-400/40 bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-50"
          >
            เปิดประตูเอาผ้าออกจากเครื่อง (คืนสถานะ AVAILABLE)
          </button>
        </div>
      ) : null}

      {booking.status === "MOVED_TO_HOLDING" && holdingSlot ? (
        <div className="mt-3 space-y-2.5 rounded-xl border border-pink-400/30 bg-pink-500/10 p-3">
          <p className="text-xs font-semibold text-pink-200">
            ผ้าถูกย้ายไปช่อง {holdingSlot.slot_code} ({holdingSlot.slot_type} · {holdingSlot.zone})
          </p>
          {holdingSlot.slot_type === "LOCKER" ? (
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                placeholder="PIN 4 หลัก"
                value={lockerPin}
                onChange={(e) => onChangeLockerPin(e.target.value.replace(/\D/g, ""))}
                className="sf-input w-28 rounded-lg px-2.5 py-2 font-mono text-xs tabular-nums tracking-widest"
              />
              <button
                type="button"
                disabled={isBusy || lockerPin.length !== 4}
                onClick={() => onHoldingPickup(booking, holdingSlot)}
                className="flex-1 rounded-lg border border-pink-400/40 bg-pink-500/25 px-3 py-2 text-xs font-semibold text-pink-100 transition hover:bg-pink-500/35 disabled:opacity-45"
              >
                ปลดล็อก &amp; รับผ้าคืน
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onHoldingPickup(booking, holdingSlot)}
              className="w-full rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
            >
              ยืนยันรับผ้าคืนจากตะกร้า {holdingSlot.slot_code}
            </button>
          )}
        </div>
      ) : null}

      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-xs tabular-nums">
        <span className="text-slate-500">{formatDateTime(booking.created_at)}</span>
        <span className="font-bold text-white">
          {formatThb(booking.pricing_snapshot.total_thb)}
        </span>
      </div>
    </div>
  );
}
