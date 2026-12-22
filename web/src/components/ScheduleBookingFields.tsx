"use client";

import {
  formatDateTime,
  formatScheduleWindow,
  toLocalDateTimeInputValue,
} from "@/lib/format";
import type { MachineOut, MachineScheduleSlotOut } from "@/types/domain";

export interface ScheduleBookingFieldsProps {
  machine: MachineOut | null;
  scheduleSlots: MachineScheduleSlotOut[];
  loadingSchedule: boolean;
  washStartLocal: string;
  pickupLocal: string;
  gracePeriodMinutes?: number;
  onChangeWashStartLocal: (value: string) => void;
  onChangePickupLocal: (value: string) => void;
}

function defaultCycleMinutes(machine: MachineOut | null): number {
  return machine?.machine_type === "DRYER" ? 40 : 30;
}

function roundUpToFiveMinutes(date: Date): Date {
  const ms = 5 * 60 * 1000;
  return new Date(Math.ceil(date.getTime() / ms) * ms);
}

export function getDefaultScheduleInputs(machine: MachineOut | null): {
  washStartLocal: string;
  pickupLocal: string;
} {
  const start = roundUpToFiveMinutes(new Date(Date.now() + 60 * 60 * 1000));
  const duration = defaultCycleMinutes(machine);
  const pickup = new Date(start.getTime() + (duration + 60) * 60 * 1000);
  return {
    washStartLocal: toLocalDateTimeInputValue(start),
    pickupLocal: toLocalDateTimeInputValue(pickup),
  };
}

export function ScheduleBookingFields({
  machine,
  scheduleSlots,
  loadingSchedule,
  washStartLocal,
  pickupLocal,
  gracePeriodMinutes = 15,
  onChangeWashStartLocal,
  onChangePickupLocal,
}: ScheduleBookingFieldsProps) {
  const cycleMinutes = defaultCycleMinutes(machine);
  const washStartDate = washStartLocal ? new Date(washStartLocal) : null;
  const validStart =
    washStartDate !== null && !Number.isNaN(washStartDate.getTime()) ? washStartDate : null;
  const washEndDate = validStart
    ? new Date(validStart.getTime() + cycleMinutes * 60 * 1000)
    : null;

  const pickupDate = pickupLocal ? new Date(pickupLocal) : null;
  const validPickup =
    pickupDate !== null && !Number.isNaN(pickupDate.getTime()) ? pickupDate : null;

  const pickupTooEarly = Boolean(
    washEndDate && validPickup && validPickup.getTime() < washEndDate.getTime()
  );
  const pickupWaitMinutes =
    washEndDate && validPickup
      ? Math.round((validPickup.getTime() - washEndDate.getTime()) / 60000)
      : 0;
  const willAutoHold = !pickupTooEarly && pickupWaitMinutes > gracePeriodMinutes;

  function applyWashPreset(offsetMinutes: number | "TOMORROW_9AM") {
    const nextStart =
      offsetMinutes === "TOMORROW_9AM"
        ? (() => {
            const d = new Date();
            d.setDate(d.getDate() + 1);
            d.setHours(9, 0, 0, 0);
            return d;
          })()
        : roundUpToFiveMinutes(new Date(Date.now() + offsetMinutes * 60 * 1000));

    const nextEnd = new Date(nextStart.getTime() + cycleMinutes * 60 * 1000);
    onChangeWashStartLocal(toLocalDateTimeInputValue(nextStart));

    // Preserve user's pickup wait offset if valid, otherwise default to +60m after wash end
    const currentOffsetMin =
      pickupWaitMinutes >= 0 && pickupWaitMinutes <= 24 * 60 ? pickupWaitMinutes : 60;
    const nextPickup = new Date(nextEnd.getTime() + currentOffsetMin * 60 * 1000);
    onChangePickupLocal(toLocalDateTimeInputValue(nextPickup));
  }

  function applyPickupOffset(extraMinutesAfterWash: number) {
    if (!washEndDate) {
      return;
    }
    const nextPickup = new Date(washEndDate.getTime() + extraMinutesAfterWash * 60 * 1000);
    onChangePickupLocal(toLocalDateTimeInputValue(nextPickup));
  }

  return (
    <div className="space-y-3.5 rounded-xl border border-indigo-400/25 bg-indigo-950/25 p-3.5">
      {/* Existing Schedule Timeline on Selected Machine */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-indigo-200">
            ตารางคิวที่มีอยู่แล้วบนตู้ {machine?.code ?? "—"}
          </span>
          <span className="text-[10px] text-slate-400">เว้นอย่างน้อย 5 นาทีระหว่างรอบ</span>
        </div>

        {loadingSchedule ? (
          <p className="mt-1.5 text-[11px] text-slate-400">กำลังตรวจสอบตารางคิวว่าง...</p>
        ) : scheduleSlots.length === 0 ? (
          <p className="mt-1.5 rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
            ตู้นี้ยังไม่มีคิวจองล่วงหน้า — เลือกช่วงเวลาที่ต้องการได้เลย
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {scheduleSlots.map((slot) => (
              <span
                key={slot.booking_id}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/12 px-2 py-1 text-[10px] font-semibold tabular-nums text-amber-200"
              >
                <span>{formatScheduleWindow(slot.wash_start_at, slot.wash_end_at)}</span>
                <span className="text-amber-300/70">· {slot.status}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 1. Wash Start Time */}
      <div className="space-y-1.5">
        <label htmlFor="wash-start-at" className="block text-xs font-semibold text-slate-200">
          เวลาเริ่มซัก / อบผ้า
        </label>
        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              { label: "+30 น.", offset: 30 as const },
              { label: "+1 ชม.", offset: 60 as const },
              { label: "+2 ชม.", offset: 120 as const },
              { label: "พรุ่งนี้ 09:00", offset: "TOMORROW_9AM" as const },
            ]
          ).map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => applyWashPreset(preset.offset)}
              className="rounded-lg border border-white/10 bg-white/[0.04] px-1.5 py-1.5 text-[10px] font-semibold text-slate-200 transition hover:border-cyan-400/40 hover:bg-cyan-500/15 hover:text-cyan-100"
            >
              {preset.label}
            </button>
          ))}
        </div>
        <input
          id="wash-start-at"
          type="datetime-local"
          required
          value={washStartLocal}
          onChange={(e) => {
            const nextVal = e.target.value;
            onChangeWashStartLocal(nextVal);
            const parsed = new Date(nextVal);
            if (!Number.isNaN(parsed.getTime())) {
              const nextEnd = new Date(parsed.getTime() + cycleMinutes * 60 * 1000);
              if (!validPickup || validPickup.getTime() < nextEnd.getTime()) {
                onChangePickupLocal(toLocalDateTimeInputValue(nextEnd));
              }
            }
          }}
          className="sf-input w-full rounded-xl px-3 py-2 text-xs tabular-nums"
        />
        {washEndDate ? (
          <p className="text-[11px] tabular-nums text-cyan-200/90">
            รอบทำงาน {cycleMinutes} นาที → คาดว่าเสร็จเวลา{" "}
            <strong className="text-white">{formatDateTime(washEndDate.toISOString())}</strong>
          </p>
        ) : null}
      </div>

      {/* 2. Separate Pickup Time */}
      <div className="space-y-1.5 border-t border-white/10 pt-3">
        <label htmlFor="pickup-scheduled-at" className="block text-xs font-semibold text-slate-200">
          เวลานัดมารับผ้าคืน <span className="font-normal text-slate-400">(แยกจากเวลาซักได้)</span>
        </label>
        <div className="grid grid-cols-4 gap-1.5">
          {[
            { label: "รับทันที", extraMin: 0 },
            { label: "+30 น.", extraMin: 30 },
            { label: "+1 ชม.", extraMin: 60 },
            { label: "+2 ชม.", extraMin: 120 },
          ].map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => applyPickupOffset(preset.extraMin)}
              className="rounded-lg border border-white/10 bg-white/[0.04] px-1.5 py-1.5 text-[10px] font-semibold text-slate-200 transition hover:border-violet-400/40 hover:bg-violet-500/15 hover:text-violet-100"
            >
              {preset.label}
            </button>
          ))}
        </div>
        <input
          id="pickup-scheduled-at"
          type="datetime-local"
          required
          min={washEndDate ? toLocalDateTimeInputValue(washEndDate) : undefined}
          value={pickupLocal}
          onChange={(e) => onChangePickupLocal(e.target.value)}
          className="sf-input w-full rounded-xl px-3 py-2 text-xs tabular-nums"
        />

        {pickupTooEarly ? (
          <p className="rounded-lg border border-rose-400/35 bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-200">
            เวลานัดรับผ้าต้องไม่เร็วกว่าเวลาซักเสร็จ
          </p>
        ) : willAutoHold ? (
          <div className="rounded-lg border border-violet-400/35 bg-violet-500/15 px-2.5 py-2 text-[11px] leading-relaxed text-violet-100">
            <p className="font-semibold text-violet-200">
              ฝากพักผ้าฟรีอัตโนมัติ (Graceful Turnover · ไม่มีค่าปรับ)
            </p>
            <p className="mt-0.5 text-slate-300">
              คุณนัดรับช้ากว่าเวลาเสร็จ ~{pickupWaitMinutes} นาที ระบบจะแจ้งพนักงานย้ายผ้าเข้าตะกร้า{" "}
              <code className="text-violet-200">BASKET</code> หรือตู้{" "}
              <code className="text-violet-200">LOCKER</code> (ส่ง PIN ทางอีเมล) เพื่อคืนเครื่องให้คิวถัดไป
            </p>
          </div>
        ) : (
          <p className="text-[11px] text-emerald-300/90">
            นัดรับภายใน Grace Period {gracePeriodMinutes} นาทีหลังเครื่องทำงานเสร็จ
          </p>
        )}
      </div>
    </div>
  );
}
