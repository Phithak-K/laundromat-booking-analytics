"use client";

import type { FormEvent } from "react";

import type { MachineStatus, TelemetryEventType } from "@/types/domain";

const EVENT_TYPES: TelemetryEventType[] = [
  "HEARTBEAT",
  "CYCLE_STARTED",
  "SPIN_PHASE",
  "CYCLE_COMPLETED",
  "DOOR_OPENED",
  "FAULT",
];

const TARGET_STATUSES: Array<"" | MachineStatus> = [
  "",
  "AVAILABLE",
  "RESERVED",
  "RUNNING",
  "WASH_COMPLETED",
  "OFFLINE",
  "MAINTENANCE",
];

export interface ManualTelemetryFormProps {
  machineId: string;
  eventType: TelemetryEventType;
  targetStatus: "" | MachineStatus;
  powerWatts: string;
  waterTempC: string;
  drumRpm: string;
  remainingSeconds: string;
  durationSeconds: string;
  submitting: boolean;
  onChangeEventType: (value: TelemetryEventType) => void;
  onChangeTargetStatus: (value: "" | MachineStatus) => void;
  onChangePowerWatts: (value: string) => void;
  onChangeWaterTempC: (value: string) => void;
  onChangeDrumRpm: (value: string) => void;
  onChangeRemainingSeconds: (value: string) => void;
  onChangeDurationSeconds: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function ManualTelemetryForm({
  machineId,
  eventType,
  targetStatus,
  powerWatts,
  waterTempC,
  drumRpm,
  remainingSeconds,
  durationSeconds,
  submitting,
  onChangeEventType,
  onChangeTargetStatus,
  onChangePowerWatts,
  onChangeWaterTempC,
  onChangeDrumRpm,
  onChangeRemainingSeconds,
  onChangeDurationSeconds,
  onSubmit,
}: ManualTelemetryFormProps) {
  return (
    <form onSubmit={onSubmit} className="sf-glass lg:col-span-2 space-y-4 rounded-2xl p-5">
      <div>
        <h2 className="text-base font-bold text-white">Manual Single Telemetry Event</h2>
        <p className="text-xs text-slate-400">
          ทดลองปรับ RPM ≥ 800 (สั่น + Speed Blur) หรือ Temp ≥ 50°C (สีส้มแดง + ไอน้ำ) แล้วยิงเข้า
          Time-Series
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="sim-event" className="block text-xs font-semibold text-slate-300">
            Event Type
          </label>
          <select
            id="sim-event"
            value={eventType}
            onChange={(e) => onChangeEventType(e.target.value as TelemetryEventType)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-sm"
          >
            {EVENT_TYPES.map((evt) => (
              <option key={evt} value={evt}>
                {evt}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="sim-status" className="block text-xs font-semibold text-slate-300">
            Update Status
          </label>
          <select
            id="sim-status"
            value={targetStatus}
            onChange={(e) => onChangeTargetStatus(e.target.value as "" | MachineStatus)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-sm"
          >
            {TARGET_STATUSES.map((st) => (
              <option key={st || "unchanged"} value={st}>
                {st === "" ? "(Keep unchanged)" : st}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="sim-watts" className="block text-xs font-semibold text-slate-300">
            Power (Watts)
          </label>
          <input
            id="sim-watts"
            type="text"
            value={powerWatts}
            onChange={(e) => onChangePowerWatts(e.target.value)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
          />
        </div>
        <div>
          <label htmlFor="sim-temp" className="block text-xs font-semibold text-slate-300">
            Water Temp (°C)
          </label>
          <input
            id="sim-temp"
            type="text"
            value={waterTempC}
            onChange={(e) => onChangeWaterTempC(e.target.value)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div>
          <label htmlFor="sim-rpm" className="block text-xs font-semibold text-slate-300">
            Drum RPM
          </label>
          <input
            id="sim-rpm"
            type="number"
            min={0}
            max={2000}
            value={drumRpm}
            onChange={(e) => onChangeDrumRpm(e.target.value)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
          />
        </div>
        <div>
          <label htmlFor="sim-rem" className="block text-xs font-semibold text-slate-300">
            Remaining (s)
          </label>
          <input
            id="sim-rem"
            type="number"
            min={0}
            max={10800}
            value={remainingSeconds}
            onChange={(e) => onChangeRemainingSeconds(e.target.value)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
          />
        </div>
        <div>
          <label htmlFor="sim-dur" className="block text-xs font-semibold text-slate-300">
            Duration Δt (s)
          </label>
          <input
            id="sim-dur"
            type="number"
            min={1}
            max={3600}
            value={durationSeconds}
            onChange={(e) => onChangeDurationSeconds(e.target.value)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={submitting || !machineId}
        className="w-full rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:border-white/30 hover:bg-white/15 disabled:opacity-50"
      >
        {submitting ? "Sending POST /api/simulator/telemetry..." : "Emit Single Telemetry Event"}
      </button>
    </form>
  );
}
