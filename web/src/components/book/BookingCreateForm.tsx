"use client";

import type { FormEvent } from "react";

import { ScheduleBookingFields } from "@/components/ScheduleBookingFields";
import { formatThb, parseDecimalDisplay } from "@/lib/format";
import type {
  BookingMode,
  MachineOut,
  MachineScheduleSlotOut,
  WaterTemperature,
} from "@/types/domain";

const TEMP_BUTTON_ACTIVE: Record<WaterTemperature, string> = {
  COLD: "border-cyan-400/50 bg-cyan-500/20 text-cyan-100",
  WARM: "border-amber-400/50 bg-amber-500/20 text-amber-100",
  HOT: "border-rose-400/50 bg-rose-500/20 text-rose-100",
};

interface BookingCreateFormProps {
  bookingMode: BookingMode;
  selectedMachine: MachineOut | null;
  selectedMachineId: string;
  customerAlias: string;
  waterTemp: WaterTemperature;
  scheduleSlots: MachineScheduleSlotOut[];
  loadingSchedule: boolean;
  washStartLocal: string;
  pickupLocal: string;
  submitting: boolean;
  onChangeCustomerAlias: (alias: string) => void;
  onChangeWaterTemp: (temp: WaterTemperature) => void;
  onChangeWashStartLocal: (value: string) => void;
  onChangePickupLocal: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function BookingCreateForm({
  bookingMode,
  selectedMachine,
  selectedMachineId,
  customerAlias,
  waterTemp,
  scheduleSlots,
  loadingSchedule,
  washStartLocal,
  pickupLocal,
  submitting,
  onChangeCustomerAlias,
  onChangeWaterTemp,
  onChangeWashStartLocal,
  onChangePickupLocal,
  onSubmit,
}: BookingCreateFormProps) {
  const previewBase = selectedMachine
    ? parseDecimalDisplay(selectedMachine.pricing.base_price_thb)
    : 0;
  const previewSurcharge = selectedMachine
    ? waterTemp === "HOT"
      ? parseDecimalDisplay(selectedMachine.pricing.hot_surcharge_thb)
      : waterTemp === "WARM"
        ? parseDecimalDisplay(selectedMachine.pricing.warm_surcharge_thb)
        : 0
    : 0;
  const previewTotal = (previewBase + previewSurcharge).toFixed(2);

  return (
    <form onSubmit={onSubmit} className="sf-glass-elevated space-y-4 rounded-2xl p-4">
      <h2 className="text-sm font-bold text-white">
        {bookingMode === "SCHEDULED"
          ? "2. กำหนดเวลาซัก & เวลานัดรับผ้า (กันคิวซ้อนอัตโนมัติ)"
          : "2. ยืนยันการจอง (ล็อกคิว 5 นาที + แจ้งเตือนเมล)"}
      </h2>

      <div>
        <label htmlFor="customer-alias" className="block text-xs font-semibold text-slate-300">
          ชื่อเล่น / ข้อมูลอ้างอิง
        </label>
        <input
          id="customer-alias"
          type="text"
          required
          minLength={2}
          maxLength={60}
          value={customerAlias}
          onChange={(e) => onChangeCustomerAlias(e.target.value)}
          placeholder="เช่น คุณมิ้นท์"
          className="sf-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
        />
      </div>

      <div>
        <span className="block text-xs font-semibold text-slate-300">อุณหภูมิน้ำ</span>
        <div className="mt-1.5 grid grid-cols-3 gap-2">
          {(["COLD", "WARM", "HOT"] as WaterTemperature[]).map((temp) => {
            const supported = selectedMachine
              ? selectedMachine.supported_temps.includes(temp)
              : true;
            const active = waterTemp === temp;
            const surchargeText =
              selectedMachine && temp === "WARM"
                ? `+${formatThb(selectedMachine.pricing.warm_surcharge_thb)}`
                : selectedMachine && temp === "HOT"
                  ? `+${formatThb(selectedMachine.pricing.hot_surcharge_thb)}`
                  : "ปกติ";
            return (
              <button
                key={temp}
                type="button"
                disabled={!supported}
                onClick={() => onChangeWaterTemp(temp)}
                className={`rounded-xl border px-2 py-2.5 text-xs font-semibold transition ${
                  active
                    ? TEMP_BUTTON_ACTIVE[temp]
                    : supported
                      ? "border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25 hover:bg-white/[0.07]"
                      : "cursor-not-allowed border-white/[0.05] bg-white/[0.015] text-slate-600"
                }`}
              >
                <div>{temp}</div>
                <div className="mt-0.5 text-[10px] tabular-nums opacity-80">
                  {supported ? surchargeText : "ไม่รองรับ"}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {bookingMode === "SCHEDULED" ? (
        <ScheduleBookingFields
          machine={selectedMachine}
          scheduleSlots={scheduleSlots}
          loadingSchedule={loadingSchedule}
          washStartLocal={washStartLocal}
          pickupLocal={pickupLocal}
          onChangeWashStartLocal={onChangeWashStartLocal}
          onChangePickupLocal={onChangePickupLocal}
        />
      ) : null}

      {selectedMachine ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 text-xs tabular-nums">
          <div className="flex justify-between text-slate-400">
            <span>ค่าบริการฐาน ({selectedMachine.code})</span>
            <span className="text-slate-200">
              {formatThb(selectedMachine.pricing.base_price_thb)}
            </span>
          </div>
          <div className="mt-1.5 flex justify-between text-slate-400">
            <span>ส่วนต่างอุณหภูมิน้ำ ({waterTemp})</span>
            <span className="text-slate-200">{formatThb(previewSurcharge.toFixed(2))}</span>
          </div>
          <div className="mt-2.5 flex justify-between border-t border-white/10 pt-2.5 text-sm font-bold text-white">
            <span>ยอดรวมสุทธิ (ไม่มีค่าปรับล่วงเวลา)</span>
            <span className="text-cyan-300">{formatThb(previewTotal)}</span>
          </div>
        </div>
      ) : null}

      <button
        type="submit"
        disabled={submitting || !selectedMachineId || !customerAlias.trim()}
        className="w-full rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 px-4 py-3 text-sm font-semibold text-white shadow-[0_8px_24px_-6px_rgba(34,211,238,0.55)] transition hover:from-cyan-400 hover:to-indigo-400 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {submitting
          ? "กำลังตรวจสอบคิวซ้อน & บันทึกลง MongoDB..."
          : bookingMode === "SCHEDULED"
            ? "ยืนยันจองเวลาล่วงหน้า + แยกเวลารับผ้า"
            : "จองคิว (ล็อกเครื่อง 5 นาที)"}
      </button>
    </form>
  );
}
