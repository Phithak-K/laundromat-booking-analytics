"use client";

import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDateTime, formatThb } from "@/lib/format";
import type { MachineOut } from "@/types/domain";

export interface MachineFleetTableProps {
  machines: MachineOut[];
  busyKey: string | null;
  onUnloadMachine: (machine: MachineOut) => void;
}

export function MachineFleetTable({
  machines,
  busyKey,
  onUnloadMachine,
}: MachineFleetTableProps) {
  return (
    <section className="sf-glass lg:col-span-2 rounded-2xl p-5">
      <h2 className="text-base font-bold text-white">Machine Fleet Status</h2>
      <p className="text-xs text-slate-400">
        เอกสารจาก `machines` พร้อมตัวนับรอบสะสม (`$inc` cycle_count) และเกณฑ์บำรุงรักษา
      </p>

      {machines.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            title="No machines registered"
            description="Seed starter machines or create one via POST /api/machines."
          />
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2.5 pr-3">Code</th>
                <th className="py-2.5 pr-3">Type / Cap</th>
                <th className="py-2.5 pr-3">Cycles</th>
                <th className="py-2.5 pr-3">Base Price</th>
                <th className="py-2.5 pr-3">Status</th>
                <th className="py-2.5">Updated / Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {machines.map((machine) => {
                const pct = Math.min(
                  100,
                  Math.round(
                    (machine.cycle_count / Math.max(1, machine.maintenance_threshold_cycles)) * 100
                  )
                );
                const nearMaintenance = pct >= 85;
                return (
                  <tr key={machine.id} className="transition hover:bg-white/[0.025]">
                    <td className="py-3 pr-3 font-semibold text-white">
                      <span className="font-mono text-cyan-200">{machine.code}</span>
                      <div className="text-xs font-normal text-slate-400">{machine.label}</div>
                    </td>
                    <td className="py-3 pr-3 text-xs tabular-nums text-slate-300">
                      {machine.machine_type} · {machine.capacity_kg} kg
                    </td>
                    <td className="py-3 pr-3 text-xs tabular-nums">
                      <span
                        className={`font-semibold ${
                          nearMaintenance ? "text-amber-300" : "text-slate-100"
                        }`}
                      >
                        {machine.cycle_count} / {machine.maintenance_threshold_cycles}
                      </span>
                      <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-white/10">
                        <div
                          className={`h-full rounded-full ${
                            nearMaintenance ? "bg-amber-400" : "bg-cyan-400"
                          }`}
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-3 pr-3 font-medium tabular-nums text-white">
                      {formatThb(machine.pricing.base_price_thb)}
                    </td>
                    <td className="py-3 pr-3">
                      <StatusBadge status={machine.status} />
                    </td>
                    <td className="py-3 text-xs tabular-nums text-slate-400">
                      {machine.status === "WASH_COMPLETED" ? (
                        <button
                          type="button"
                          disabled={busyKey === `unload-${machine.id}`}
                          onClick={() => onUnloadMachine(machine)}
                          className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          เอาผ้าออก → ว่าง
                        </button>
                      ) : (
                        formatDateTime(machine.updated_at)
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
