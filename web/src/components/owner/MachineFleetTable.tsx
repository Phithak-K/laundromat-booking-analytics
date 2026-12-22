"use client";

import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDateTime, formatThb } from "@/lib/format";
import type { MachineOut } from "@/types/domain";

export interface MachineFleetTableProps {
  machines: MachineOut[];
  busyKey: string | null;
  onUnloadMachine: (machine: MachineOut) => void;
  onSelectForMaintenance: (machine: MachineOut) => void;
}

export function MachineFleetTable({
  machines,
  busyKey,
  onUnloadMachine,
  onSelectForMaintenance,
}: MachineFleetTableProps) {
  return (
    <section className="sf-glass lg:col-span-2 rounded-2xl p-5">
      <h2 className="text-base font-bold text-white">Machine Fleet Status</h2>
      <p className="text-xs text-slate-400">
        เอกสารจาก `machines` พร้อมตัวนับรอบดูแลรักษา (`cycles_since_maintenance`) และยอดสะสมตลอดอายุการใช้งาน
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
                <th className="py-2.5 pr-3">Cycles (รอบซ่อม)</th>
                <th className="py-2.5 pr-3">Base Price</th>
                <th className="py-2.5 pr-3">Status</th>
                <th className="py-2.5">Updated / Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {machines.map((machine) => {
                const sinceMaint = machine.cycles_since_maintenance;
                const pct = Math.min(
                  100,
                  Math.round(
                    (sinceMaint / Math.max(1, machine.maintenance_threshold_cycles)) * 100
                  )
                );
                const overdue = sinceMaint >= machine.maintenance_threshold_cycles;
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
                          overdue
                            ? "text-rose-300"
                            : nearMaintenance
                              ? "text-amber-300"
                              : "text-slate-100"
                        }`}
                      >
                        {sinceMaint} / {machine.maintenance_threshold_cycles}
                      </span>
                      <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-white/10">
                        <div
                          className={`h-full rounded-full ${
                            overdue
                              ? "bg-rose-400"
                              : nearMaintenance
                                ? "bg-amber-400"
                                : "bg-cyan-400"
                          }`}
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        สะสมรวม {machine.cycle_count} รอบ
                      </div>
                    </td>
                    <td className="py-3 pr-3 font-medium tabular-nums text-white">
                      {formatThb(machine.pricing.base_price_thb)}
                    </td>
                    <td className="py-3 pr-3">
                      <StatusBadge status={machine.status} />
                    </td>
                    <td className="py-3 text-xs tabular-nums text-slate-400">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {machine.status === "WASH_COMPLETED" ? (
                          <button
                            type="button"
                            disabled={busyKey === `unload-${machine.id}`}
                            onClick={() => onUnloadMachine(machine)}
                            className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                          >
                            เอาผ้าออก → ว่าง
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={machine.status === "RUNNING"}
                          onClick={() => onSelectForMaintenance(machine)}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            overdue
                              ? "border-rose-400/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                              : "border-white/15 bg-white/[0.04] text-slate-200 hover:border-cyan-400/40 hover:text-cyan-200"
                          }`}
                        >
                          ล้างถัง / ซ่อม
                        </button>
                      </div>
                      <div className="mt-1 text-[10px] text-slate-500">
                        {formatDateTime(machine.updated_at)}
                      </div>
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
