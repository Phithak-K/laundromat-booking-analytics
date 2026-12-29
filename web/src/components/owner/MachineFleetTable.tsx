"use client";

import { useState } from "react";
import type { FormEvent } from "react";

import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDateTime, formatThb } from "@/lib/format";
import type {
  MachineCreate,
  MachineOut,
  MachineStatus,
  MachineType,
  WaterTemperature,
} from "@/types/domain";

export interface MachineFleetTableProps {
  machines: MachineOut[];
  busyKey: string | null;
  onUnloadMachine: (machine: MachineOut) => void;
  onSelectForMaintenance: (machine: MachineOut) => void;
  onToggleMachineStatus: (machine: MachineOut, nextStatus: MachineStatus) => void;
  onCreateMachine: (payload: MachineCreate) => Promise<boolean>;
}

export function MachineFleetTable({
  machines,
  busyKey,
  onUnloadMachine,
  onSelectForMaintenance,
  onToggleMachineStatus,
  onCreateMachine,
}: MachineFleetTableProps) {
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [code, setCode] = useState<string>("");
  const [label, setLabel] = useState<string>("");
  const [machineType, setMachineType] = useState<MachineType>("WASHER");
  const [capacityKg, setCapacityKg] = useState<number>(14);
  const [basePrice, setBasePrice] = useState<string>("50.00");

  async function handleAddSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!code.trim() || !label.trim()) {
      return;
    }
    const isDryer = machineType === "DRYER";
    const supportedTemps: WaterTemperature[] = isDryer
      ? ["WARM", "HOT"]
      : ["COLD", "WARM", "HOT"];
    const baseNum = Number.parseFloat(basePrice);
    const normalizedBase = Number.isFinite(baseNum) && baseNum > 0 ? baseNum.toFixed(2) : "50.00";
    const litersPerCycle = isDryer ? "0.00" : capacityKg >= 18 ? "140.00" : capacityKg >= 14 ? "110.00" : "80.00";

    const ok = await onCreateMachine({
      code: code.trim().toUpperCase(),
      label: label.trim(),
      machine_type: machineType,
      capacity_kg: capacityKg,
      supported_temps: supportedTemps,
      pricing: {
        base_price_thb: normalizedBase,
        warm_surcharge_thb: isDryer ? "0.00" : "10.00",
        hot_surcharge_thb: isDryer ? "10.00" : "20.00",
      },
      energy_profile: {
        cold_kwh_per_cycle: isDryer ? "0.0000" : "0.2800",
        warm_kwh_per_cycle: isDryer ? "1.6500" : "0.8500",
        hot_kwh_per_cycle: isDryer ? "2.3500" : "1.5500",
        water_liters_per_cycle: litersPerCycle,
      },
      maintenance_threshold_cycles: isDryer ? 250 : 300,
    });
    if (ok) {
      setCode("");
      setLabel("");
      setShowAddForm(false);
    }
  }

  return (
    <section className="sf-glass lg:col-span-2 rounded-2xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">Machine Fleet Status</h2>
          <p className="text-xs text-slate-400">
            เอกสารจาก `machines` พร้อมตัวนับรอบดูแลรักษา (`cycles_since_maintenance`) และสลับโหมดปิดซ่อมได้ทันที
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          className="rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25"
        >
          {showAddForm ? "ปิดฟอร์ม" : "+ เพิ่มเครื่องใหม่"}
        </button>
      </div>

      {showAddForm ? (
        <form
          onSubmit={(e) => void handleAddSubmit(e)}
          className="mt-4 grid gap-3 rounded-xl border border-cyan-400/25 bg-[#09090f]/75 p-4 text-xs sm:grid-cols-5"
        >
          <div>
            <label className="block text-[11px] text-slate-400">รหัสตู้ (Code)</label>
            <input
              type="text"
              required
              placeholder="W-20A"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="sf-input mt-1 w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] text-slate-400">ชื่อเรียกตู้ (Label)</label>
            <input
              type="text"
              required
              placeholder="Washer #5 (14 kg Inverter)"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="sf-input mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400">ประเภท / กก.</label>
            <div className="mt-1 flex gap-1.5">
              <select
                value={machineType}
                onChange={(e) => setMachineType(e.target.value as MachineType)}
                className="sf-input w-full rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="WASHER">WASHER</option>
                <option value="DRYER">DRYER</option>
              </select>
              <input
                type="number"
                min={5}
                max={40}
                value={capacityKg}
                onChange={(e) => setCapacityKg(Number.parseInt(e.target.value, 10) || 14)}
                className="sf-input w-16 rounded-lg px-2 py-1.5 text-xs tabular-nums"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400">ราคาฐาน (฿)</label>
            <div className="mt-1 flex gap-1.5">
              <input
                type="number"
                step="5"
                min="10"
                value={basePrice}
                onChange={(e) => setBasePrice(e.target.value)}
                className="sf-input w-full rounded-lg px-2 py-1.5 text-xs tabular-nums"
              />
              <button
                type="submit"
                disabled={busyKey === "create-machine"}
                className="shrink-0 rounded-lg bg-cyan-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
              >
                เพิ่ม
              </button>
            </div>
          </div>
        </form>
      ) : null}

      {machines.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            title="No machines registered"
            description="Seed starter machines or click + เพิ่มเครื่องใหม่ above."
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
                const isStatusBusy = busyKey === `status-${machine.id}`;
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
                        {machine.status === "AVAILABLE" ? (
                          <button
                            type="button"
                            disabled={isStatusBusy}
                            onClick={() => onToggleMachineStatus(machine, "MAINTENANCE")}
                            className="rounded-lg border border-amber-400/35 bg-amber-500/12 px-2 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/22 disabled:opacity-50"
                          >
                            ปิดซ่อม
                          </button>
                        ) : machine.status === "MAINTENANCE" || machine.status === "OFFLINE" ? (
                          <button
                            type="button"
                            disabled={isStatusBusy}
                            onClick={() => onToggleMachineStatus(machine, "AVAILABLE")}
                            className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                          >
                            เปิดใช้งาน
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
