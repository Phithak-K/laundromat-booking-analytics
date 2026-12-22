"use client";

import { EmptyState } from "@/components/EmptyState";
import { formatDateTime, formatDecimal, formatThb } from "@/lib/format";
import type { TelemetryRecordOut } from "@/types/domain";

export interface RecentTelemetryTableProps {
  telemetry: TelemetryRecordOut[];
  onRefresh: () => void;
}

export function RecentTelemetryTable({ telemetry, onRefresh }: RecentTelemetryTableProps) {
  return (
    <section className="sf-glass lg:col-span-3 rounded-2xl p-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-bold text-white">
            Recent Time-Series Telemetry{" "}
            <span className="tabular-nums text-slate-400">({telemetry.length})</span>
          </h2>
          <p className="text-xs text-slate-400">GET /api/simulator/telemetry</p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/[0.09]"
        >
          Refresh
        </button>
      </div>

      {telemetry.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            title="No telemetry events recorded yet"
            description="Press 'จำลองร้านคึกคัก' or start individual machines above to stream live Time-Series telemetry."
          />
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Machine</th>
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3">RPM / Temp / W</th>
                <th className="py-2 pr-3">Energy Δ</th>
                <th className="py-2">Cost Δ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {telemetry.map((rec, idx) => (
                <tr
                  key={`${rec.meta.machine_id}-${rec.timestamp}-${idx}`}
                  className="transition hover:bg-white/[0.025]"
                >
                  <td className="py-2.5 pr-3 text-slate-400">{formatDateTime(rec.timestamp)}</td>
                  <td className="py-2.5 pr-3 font-mono font-semibold text-cyan-200">
                    {rec.meta.machine_code}
                  </td>
                  <td className="py-2.5 pr-3">
                    <span className="rounded-md border border-white/10 bg-white/[0.05] px-2 py-0.5 font-medium text-slate-200">
                      {rec.event_type}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-slate-300">
                    {rec.drum_rpm}r · {formatDecimal(rec.water_temp_c, 0)}°C ·{" "}
                    {formatDecimal(rec.power_watts, 0)}W
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-cyan-300">
                    {formatDecimal(rec.energy_kwh_delta, 4)} kWh
                  </td>
                  <td className="py-2.5 font-semibold text-emerald-300">
                    {formatThb(rec.estimated_cost_delta_thb)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
