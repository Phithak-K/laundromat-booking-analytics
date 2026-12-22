"use client";

import { useState } from "react";
import type { FormEvent } from "react";

import { formatDateTime, formatThb, parseDecimalDisplay } from "@/lib/format";
import type {
  MachineOut,
  MaintenanceLogOut,
  MaintenanceRecordCreate,
  MaintenanceType,
} from "@/types/domain";

const MAINTENANCE_TYPE_META: Record<
  MaintenanceType,
  { label: string; badgeClass: string }
> = {
  DRUM_CLEAN: {
    label: "ล้างถังซัก",
    badgeClass: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/35",
  },
  BELT_CHECK: {
    label: "ตรวจสายพาน/มอเตอร์",
    badgeClass: "bg-indigo-500/15 text-indigo-200 ring-indigo-400/35",
  },
  FILTER_CLEAN: {
    label: "ล้างฟิลเตอร์/ท่อน้ำ",
    badgeClass: "bg-emerald-500/15 text-emerald-200 ring-emerald-400/35",
  },
  REPAIR: {
    label: "ซ่อมแซม/เปลี่ยนอะไหล่",
    badgeClass: "bg-rose-500/15 text-rose-200 ring-rose-400/35",
  },
  INSPECTION: {
    label: "ตรวจเช็กทั่วไป",
    badgeClass: "bg-amber-500/15 text-amber-200 ring-amber-400/35",
  },
};

export interface MaintenancePanelProps {
  machines: MachineOut[];
  logs: MaintenanceLogOut[];
  selectedMachineId: string;
  submitting: boolean;
  onSelectMachineId: (machineId: string) => void;
  onSubmitMaintenance: (
    machineId: string,
    payload: MaintenanceRecordCreate
  ) => Promise<boolean>;
}

export function MaintenancePanel({
  machines,
  logs,
  selectedMachineId,
  submitting,
  onSelectMachineId,
  onSubmitMaintenance,
}: MaintenancePanelProps) {
  const [maintenanceType, setMaintenanceType] = useState<MaintenanceType>("DRUM_CLEAN");
  const [performedBy, setPerformedBy] = useState<string>("เจ้าของร้าน");
  const [costThb, setCostThb] = useState<string>("0.00");
  const [notes, setNotes] = useState<string>("");
  const [resetCounter, setResetCounter] = useState<boolean>(true);
  const [restoreAvailable, setRestoreAvailable] = useState<boolean>(true);
  const [filterMachineId, setFilterMachineId] = useState<string>("ALL");

  const effectiveMachineId =
    selectedMachineId || machines.find((m) => m.status !== "RUNNING")?.id || machines[0]?.id || "";
  const activeMachine = machines.find((m) => m.id === effectiveMachineId) ?? null;

  const filteredLogs =
    filterMachineId === "ALL"
      ? logs
      : logs.filter((item) => item.machine_id === filterMachineId);

  const totalMaintenanceCost = filteredLogs
    .reduce((acc, item) => acc + parseDecimalDisplay(item.cost_thb), 0)
    .toFixed(2);

  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveMachineId) {
      return;
    }
    const parsedCost = Number(costThb.trim() || "0");
    const safeCost = Number.isFinite(parsedCost) && parsedCost >= 0 ? parsedCost.toFixed(2) : "0.00";

    const ok = await onSubmitMaintenance(effectiveMachineId, {
      maintenance_type: maintenanceType,
      performed_by: performedBy.trim() || "เจ้าของร้าน",
      notes: notes.trim(),
      cost_thb: safeCost,
      reset_cycle_counter: resetCounter,
      restore_available: restoreAvailable,
    });
    if (ok) {
      setNotes("");
      setCostThb("0.00");
    }
  }

  return (
    <section id="maintenance-panel" className="sf-glass space-y-5 rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">
            Maintenance Reset &amp; ประวัติซ่อมบำรุง (`maintenance_logs`)
          </h2>
          <p className="text-xs text-slate-400">
            บันทึกการล้างถัง / ซ่อมบำรุงด้วย MongoDB Multi-Document Transaction — รีเซ็ตตัวนับรอบดูแลรักษาเป็น 0
            โดยคงยอดสะสมตลอดอายุการใช้งาน (`cycle_count`) ไว้ครบถ้วน
          </p>
        </div>
        <span className="rounded-full border border-emerald-400/30 bg-emerald-500/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-200">
          POST /api/machines/:id/maintenance
        </span>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Form: Log Maintenance & Reset Counter */}
        <form
          onSubmit={(e) => void handleFormSubmit(e)}
          className="space-y-3.5 rounded-2xl border border-white/10 bg-[#09090f]/60 p-4 lg:col-span-2"
        >
          <h3 className="text-sm font-bold text-white">บันทึกการล้างถัง / ซ่อมบำรุง</h3>

          <div>
            <label htmlFor="maint-machine" className="block text-xs font-semibold text-slate-300">
              เลือกเครื่อง
            </label>
            <select
              id="maint-machine"
              value={effectiveMachineId}
              onChange={(e) => onSelectMachineId(e.target.value)}
              className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-xs font-semibold"
            >
              {machines.map((m) => (
                <option key={m.id} value={m.id} disabled={m.status === "RUNNING"}>
                  {m.code} ({m.machine_type}) · รอบดูแล {m.cycles_since_maintenance}/
                  {m.maintenance_threshold_cycles} · สะสม {m.cycle_count}
                  {m.status === "RUNNING" ? " [กำลังปั่น]" : ""}
                </option>
              ))}
            </select>
            {activeMachine ? (
              <p className="mt-1.5 text-[11px] tabular-nums text-slate-400">
                รอบตั้งแต่ดูแลครั้งล่าสุด:{" "}
                <strong className="text-cyan-200">
                  {activeMachine.cycles_since_maintenance} /{" "}
                  {activeMachine.maintenance_threshold_cycles}
                </strong>{" "}
                · ยอดสะสมรวม: <strong className="text-white">{activeMachine.cycle_count}</strong> รอบ
                {activeMachine.last_maintained_at
                  ? ` · ล่าสุด ${formatDateTime(activeMachine.last_maintained_at)}`
                  : " · ยังไม่เคยบันทึกซ่อมบำรุง"}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor="maint-type" className="block text-xs font-semibold text-slate-300">
              ประเภทงานดูแลรักษา
            </label>
            <select
              id="maint-type"
              value={maintenanceType}
              onChange={(e) => setMaintenanceType(e.target.value as MaintenanceType)}
              className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-xs font-semibold"
            >
              {(Object.keys(MAINTENANCE_TYPE_META) as MaintenanceType[]).map((key) => (
                <option key={key} value={key}>
                  {MAINTENANCE_TYPE_META[key].label} ({key})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="maint-by" className="block text-xs font-semibold text-slate-300">
                ผู้ดำเนินการ
              </label>
              <input
                id="maint-by"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={performedBy}
                onChange={(e) => setPerformedBy(e.target.value)}
                className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label htmlFor="maint-cost" className="block text-xs font-semibold text-slate-300">
                ค่าใช้จ่าย (บาท · Decimal)
              </label>
              <input
                id="maint-cost"
                type="number"
                step="0.01"
                min="0"
                value={costThb}
                onChange={(e) => setCostThb(e.target.value)}
                className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-xs tabular-nums"
              />
            </div>
          </div>

          <div>
            <label htmlFor="maint-notes" className="block text-xs font-semibold text-slate-300">
              หมายเหตุ / รายละเอียดการซ่อม
            </label>
            <textarea
              id="maint-notes"
              rows={2}
              maxLength={300}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="เช่น ล้างถังด้วยน้ำยาฆ่าเชื้อ + ทำความสะอาดท่อเดรนและขอบยางประตู"
              className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>

          <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-300">
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={resetCounter}
                onChange={(e) => setResetCounter(e.target.checked)}
                className="mt-0.5 rounded border-white/20 bg-transparent text-cyan-400"
              />
              <span>
                <strong className="text-white">รีเซ็ตตัวนับรอบดูแลรักษาเป็น 0</strong>{" "}
                <span className="text-slate-400">(คงยอด cycle_count สะสมไว้ในประวัติ)</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={restoreAvailable}
                onChange={(e) => setRestoreAvailable(e.target.checked)}
                className="mt-0.5 rounded border-white/20 bg-transparent text-emerald-400"
              />
              <span>คืนสถานะเป็น AVAILABLE อัตโนมัติ (กรณีเครื่องอยู่ในโหมด MAINTENANCE/OFFLINE)</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting || !activeMachine || activeMachine.status === "RUNNING"}
            className="w-full rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-xs font-semibold text-white shadow-[0_6px_20px_-6px_rgba(16,185,129,0.5)] transition hover:from-emerald-400 hover:to-cyan-400 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting
              ? "กำลังบันทึก Transaction..."
              : `บันทึกการล้างถัง / ซ่อมบำรุง (${activeMachine?.code ?? "—"})`}
          </button>
        </form>

        {/* Table: Maintenance History Logs */}
        <div className="space-y-3 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">
                ประวัติซ่อมบำรุงทั้งหมด{" "}
                <span className="tabular-nums text-cyan-300">({filteredLogs.length})</span>
              </h3>
              <p className="text-[11px] tabular-nums text-slate-400">
                ค่าบำรุงรักษารวม (ตามตัวกรอง):{" "}
                <strong className="text-amber-200">{formatThb(totalMaintenanceCost)}</strong>
              </p>
            </div>
            <select
              aria-label="Filter maintenance logs by machine"
              value={filterMachineId}
              onChange={(e) => setFilterMachineId(e.target.value)}
              className="sf-input rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value="ALL">ทุกเครื่อง</option>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} ({m.machine_type})
                </option>
              ))}
            </select>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6 text-center text-xs text-slate-400">
              ยังไม่มีประวัติการซ่อมบำรุงใน `maintenance_logs` — ลองกดบันทึกการล้างถังด้านซ้ายเพื่อรีเซ็ตตัวนับรอบและเริ่มเก็บประวัติ
            </div>
          ) : (
            <div className="max-h-96 overflow-y-auto overflow-x-auto rounded-xl border border-white/10 bg-[#09090f]/50">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-slate-400">
                    <th className="px-3 py-2.5">เครื่อง / ประเภท</th>
                    <th className="px-3 py-2.5">รอบ ณ วันซ่อม</th>
                    <th className="px-3 py-2.5">ค่าใช้จ่าย</th>
                    <th className="px-3 py-2.5">ผู้ทำ / หมายเหตุ</th>
                    <th className="px-3 py-2.5">เวลาที่บันทึก</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {filteredLogs.map((log) => {
                    const meta = MAINTENANCE_TYPE_META[log.maintenance_type];
                    return (
                      <tr key={log.id} className="hover:bg-white/[0.025]">
                        <td className="px-3 py-2.5">
                          <span className="font-mono font-bold text-cyan-200">
                            {log.machine_code}
                          </span>
                          <div className="mt-1">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-white">
                            สะสม #{log.cycles_at_maintenance}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            ช่วงก่อนซ่อม {log.cycles_since_previous} รอบ
                          </div>
                          {log.counter_reset ? (
                            <span className="mt-0.5 inline-block rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                              รีเซ็ตตัวนับแล้ว ✓
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 font-semibold text-amber-200">
                          {formatThb(log.cost_thb)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-200">{log.performed_by}</div>
                          {log.notes ? (
                            <div className="mt-0.5 max-w-[200px] text-[11px] text-slate-400">
                              {log.notes}
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-500">—</div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-400">
                          {formatDateTime(log.performed_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
