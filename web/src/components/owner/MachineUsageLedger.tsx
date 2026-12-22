"use client";

import {
  formatClockTime,
  formatDateTime,
  formatDecimal,
  formatThb,
  parseDecimalDisplay,
} from "@/lib/format";
import type { CycleSource, MachineUsageSummaryOut, WeatherCondition } from "@/types/domain";

const WEATHER_BADGE: Record<WeatherCondition, string> = {
  SUNNY: "bg-amber-500/15 text-amber-200 ring-amber-400/30",
  CLOUDY: "bg-slate-400/15 text-slate-200 ring-slate-300/30",
  RAINY: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/35",
};

const SOURCE_BADGE: Record<CycleSource, { label: string; cls: string }> = {
  BOOKING: { label: "BOOKING", cls: "bg-emerald-500/15 text-emerald-200 ring-emerald-400/30" },
  SIMULATOR: { label: "SIMULATOR", cls: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/30" },
  SYNTHETIC_HISTORY: {
    label: "SYNTHETIC",
    cls: "bg-violet-500/15 text-violet-200 ring-violet-400/30",
  },
};

export interface MachineUsageLedgerProps {
  machineUsage: MachineUsageSummaryOut;
}

export function MachineUsageLedger({ machineUsage }: MachineUsageLedgerProps) {
  return (
    <section className="sf-glass space-y-5 rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">
            บันทึกจำนวนรอบการใช้งานเครื่อง (`machine_cycle_logs`)
          </h2>
          <p className="text-xs tabular-nums text-slate-400">
            Immutable Cycle Ledger สรุปจำนวนรอบใช้งานจริงแยกตามเครื่อง ที่มา (Booking / Simulator /
            Synthetic) และอุณหภูมิน้ำ — บันทึกแล้วทั้งหมด{" "}
            <strong className="text-cyan-300">{machineUsage.total_logged_cycles}</strong> รอบ
          </p>
        </div>
        <span className="rounded-full border border-cyan-400/30 bg-cyan-500/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-200">
          GET /api/analytics/machine-usage
        </span>
      </div>

      {/* Per-machine Cycle Usage & Revenue/Margin Breakdown */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs tabular-nums">
          <thead>
            <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
              <th className="py-2 pr-3">เครื่อง</th>
              <th className="py-2 pr-3">รอบสะสม</th>
              <th className="py-2 pr-3">ที่มา (Book/Sim/Hist)</th>
              <th className="py-2 pr-3">อุณหภูมิ (C/W/H)</th>
              <th className="py-2 pr-3">ยอดหยอดรวม (เฉลี่ย/รอบ)</th>
              <th className="py-2 pr-3">ต้นทุนน้ำ-ไฟ (kWh)</th>
              <th className="py-2 pr-3">กำไรสุทธิต่อตู้</th>
              <th className="py-2">ใช้งานล่าสุด</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {machineUsage.machines.map((item) => (
              <tr key={item.machine_id} className="transition hover:bg-white/[0.025]">
                <td className="py-2.5 pr-3">
                  <span className="font-mono font-bold text-cyan-200">{item.machine_code}</span>
                  <span className="ml-1.5 text-[11px] text-slate-400">
                    {item.machine_type} · {item.capacity_kg}kg
                  </span>
                </td>
                <td className="py-2.5 pr-3 font-bold text-white">
                  {item.cycle_count} รอบ
                  <span className="ml-1 font-normal text-slate-400">
                    (log {item.logged_cycles})
                  </span>
                </td>
                <td className="py-2.5 pr-3 text-slate-300">
                  <span className="text-emerald-300">{item.booking_cycles}</span> /{" "}
                  <span className="text-cyan-300">{item.simulator_cycles}</span> /{" "}
                  <span className="text-violet-300">{item.synthetic_cycles}</span>
                </td>
                <td className="py-2.5 pr-3 text-slate-300">
                  <span className="text-cyan-300">{item.cold_cycles}</span> /{" "}
                  <span className="text-amber-300">{item.warm_cycles}</span> /{" "}
                  <span className="text-rose-300">{item.hot_cycles}</span>
                </td>
                <td className="py-2.5 pr-3">
                  <span className="font-semibold text-white">
                    {formatThb(item.total_revenue_thb)}
                  </span>
                  <div className="text-[10px] text-slate-400">
                    เฉลี่ย {formatThb(item.avg_revenue_per_cycle_thb)} / รอบ
                  </div>
                </td>
                <td className="py-2.5 pr-3 text-slate-300">
                  <div>{formatThb(item.total_utility_cost_thb)}</div>
                  <div className="font-mono text-[10px] text-slate-400">
                    {formatDecimal(item.total_kwh, 2)} kWh
                  </div>
                </td>
                <td className="py-2.5 pr-3 font-bold text-emerald-300">
                  {formatThb(item.total_gross_margin_thb)}
                </td>
                <td className="py-2.5 text-slate-400">{formatDateTime(item.last_used_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Recent Cycle Ledger Entries */}
      {machineUsage.recent_logs.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            ประวัติรอบล่าสุด ({machineUsage.recent_logs.length} รายการ)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-2">รอบที่</th>
                  <th className="py-2 pr-2">เครื่อง / อุณหภูมิ</th>
                  <th className="py-2 pr-2">ที่มา / โหมด</th>
                  <th className="py-2 pr-2">หยอดจริง / ทอน</th>
                  <th className="py-2 pr-2">อากาศ</th>
                  <th className="py-2 pr-2">เวลาจริง (เริ่ม–จบ)</th>
                  <th className="py-2">กำไรสุทธิ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {machineUsage.recent_logs.slice(0, 10).map((log) => {
                  const srcBadge = SOURCE_BADGE[log.source];
                  const changeVal = parseDecimalDisplay(log.change_returned_thb);
                  return (
                    <tr key={log.id} className="hover:bg-white/[0.02]">
                      <td className="py-2 pr-2 font-mono font-bold text-white">
                        #{log.cycle_number}
                      </td>
                      <td className="py-2 pr-2">
                        <span className="font-mono font-semibold text-cyan-200">
                          {log.machine_code}
                        </span>{" "}
                        <span className="text-slate-400">· {log.water_temp}</span>
                      </td>
                      <td className="py-2 pr-2">
                        <span
                          className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${srcBadge.cls}`}
                        >
                          {srcBadge.label}
                        </span>
                        <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                          {log.timing_mode}
                        </span>
                      </td>
                      <td className="py-2 pr-2">
                        <span className="font-semibold text-amber-200">
                          {formatThb(log.amount_inserted_thb ?? log.revenue_thb)}
                        </span>
                        <span className="ml-1 text-[10px] text-slate-400">
                          ({log.payment_method}
                          {changeVal > 0 ? ` · ทอน ${formatThb(log.change_returned_thb)}` : ""})
                        </span>
                      </td>
                      <td className="py-2 pr-2">
                        <span
                          className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${WEATHER_BADGE[log.weather_condition]}`}
                        >
                          {log.weather_condition}
                        </span>
                      </td>
                      <td className="py-2 pr-2 font-mono text-[11px] text-slate-300">
                        {formatClockTime(log.started_at)} → {formatClockTime(log.completed_at)}
                      </td>
                      <td className="py-2 font-semibold text-emerald-300">
                        {formatThb(log.gross_margin_thb)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="text-xs text-slate-400">
          ยังไม่มีประวัติรอบใน `machine_cycle_logs` — ลองกด &quot;สร้างข้อมูลพยากรณ์ (60/90
          วัน)&quot; ด้านบน หรือกดรันเครื่องใน /simulator เพื่อเริ่มเก็บข้อมูล
        </p>
      )}
    </section>
  );
}
