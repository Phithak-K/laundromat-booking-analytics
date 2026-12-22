"use client";

import { CycleCountdown } from "@/components/CycleCountdown";
import { LiveClockBadge } from "@/components/LiveClockBadge";
import { LiveWeatherBadge } from "@/components/LiveWeatherBadge";
import type { LiveSocketStatus } from "@/lib/useLiveUpdates";
import type { ActiveCycleInfo, CycleTimingMode, LiveWeatherOut, MachineOut } from "@/types/domain";

export interface FleetControlBarProps {
  wsStatus: LiveSocketStatus;
  machinesCount: number;
  activeCycles: ActiveCycleInfo[];
  washCompletedMachines: MachineOut[];
  timingMode: CycleTimingMode;
  durationMinutes: number;
  busyAction: string | null;
  onWeatherLoaded?: (weather: LiveWeatherOut) => void;
  onStartRushHour: () => void;
  onStopAll: () => void;
  onResetCompletedAll: () => void;
  onFocusMachine: (machineId: string) => void;
  onStopMachine: (machineId: string) => void;
  onUnloadSingleMachine: (machine: MachineOut) => void;
}

export function FleetControlBar({
  wsStatus,
  machinesCount,
  activeCycles,
  washCompletedMachines,
  timingMode,
  durationMinutes,
  busyAction,
  onWeatherLoaded,
  onStartRushHour,
  onStopAll,
  onResetCompletedAll,
  onFocusMachine,
  onStopMachine,
  onUnloadSingleMachine,
}: FleetControlBarProps) {
  return (
    <div className="space-y-3">
      {/* Main Fleet Toolbar */}
      <section className="sf-glass-elevated flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <LiveClockBadge />
          <LiveWeatherBadge onWeatherLoaded={onWeatherLoaded} />
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${
              wsStatus === "connected"
                ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30"
                : "bg-white/[0.05] text-slate-400 ring-white/10"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                wsStatus === "connected" ? "bg-emerald-400 sf-led-blinking" : "bg-slate-500"
              }`}
            />
            {wsStatus === "connected" ? "WebSocket Live" : "WS Offline"}
          </span>

          <span className="text-xs font-semibold tabular-nums text-slate-200">
            กำลังทำงาน <strong className="text-cyan-300">{activeCycles.length}</strong> /{" "}
            {machinesCount} ตู้
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null || activeCycles.length >= machinesCount}
            onClick={onStartRushHour}
            className="rounded-xl bg-gradient-to-r from-cyan-500 via-sky-500 to-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-45"
          >
            {busyAction === "rush-hour"
              ? "กำลังสตาร์ททุกตู้..."
              : timingMode === "REALTIME"
                ? `จำลองร้านคึกคัก (เวลาจริง ${durationMinutes} น.)`
                : "จำลองร้านคึกคัก (โหมดเดโม่เร็ว)"}
          </button>

          {activeCycles.length > 0 ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onStopAll}
              className="rounded-xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-45"
            >
              หยุดทุกตู้ ({activeCycles.length})
            </button>
          ) : null}

          {washCompletedMachines.length > 0 ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onResetCompletedAll}
              className="rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-45"
            >
              เปิดประตูเอาผ้าออกทุกตู้ → AVAILABLE ({washCompletedMachines.length})
            </button>
          ) : null}
        </div>
      </section>

      {/* Per-machine Ready-to-Unload Strip (`WASH_COMPLETED` -> `AVAILABLE`) */}
      {washCompletedMachines.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3.5 py-2.5 text-xs">
          <span className="font-semibold text-violet-200">
            ตู้ที่ซัก/อบเสร็จแล้ว (กดเปิดประตูเอาผ้าออกเพื่อคืนสถานะปกติ):
          </span>
          {washCompletedMachines.map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={busyAction !== null}
              onClick={() => onUnloadSingleMachine(m)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-100 transition hover:bg-emerald-500/25 disabled:opacity-45"
            >
              <span className="font-mono">{m.code}</span>
              <span>เอาผ้าออก → ว่าง</span>
            </button>
          ))}
        </div>
      ) : null}

      {/* Active Running Cycles Strip */}
      {activeCycles.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {activeCycles.map((cycle) => (
            <div
              key={cycle.machine_id}
              className="inline-flex flex-wrap items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3 py-1.5 text-xs tabular-nums"
            >
              <button
                type="button"
                onClick={() => onFocusMachine(cycle.machine_id)}
                className="flex items-center gap-1.5 font-semibold text-cyan-100 hover:underline"
              >
                <span className="h-2 w-2 rounded-full bg-cyan-400 sf-led-blinking" />
                <span className="font-mono">{cycle.machine_code}</span>
                <span className="text-[11px] text-cyan-200/80">{cycle.water_temp}</span>
              </button>
              <CycleCountdown
                estimatedFinishAt={cycle.estimated_finish_at}
                durationSecondsTotal={cycle.duration_seconds_total}
                mode={cycle.mode}
              />
              <button
                type="button"
                onClick={() => onStopMachine(cycle.machine_id)}
                className="rounded px-1.5 py-0.5 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20"
              >
                หยุด
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
