"use client";

import { useState } from "react";

import type { CsvReportKind } from "@/lib/api";
import type { CycleSource } from "@/types/domain";

export interface ExportReportBarProps {
  busyKey: string | null;
  onExportCsv: (
    kind: CsvReportKind,
    options?: { days?: number; source?: CycleSource; months?: number }
  ) => void;
}

export function ExportReportBar({ busyKey, onExportCsv }: ExportReportBarProps) {
  const [daysFilter, setDaysFilter] = useState<string>("ALL");
  const [sourceFilter, setSourceFilter] = useState<string>("ALL");

  const resolvedDays = daysFilter === "ALL" ? undefined : Number.parseInt(daysFilter, 10);
  const resolvedSource =
    sourceFilter === "ALL" ? undefined : (sourceFilter as CycleSource);

  const isExporting = busyKey !== null && busyKey.startsWith("export-");

  return (
    <section className="sf-glass rounded-2xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">
            Export รายงานบัญชี (CSV · Excel ภาษาไทย UTF-8 BOM)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            ส่งออกข้อมูลจริงจาก MongoDB (`machine_cycle_logs` &amp; `maintenance_logs`)
            พร้อมแถวสรุปยอดรวมด้วย `Decimal128` เป๊ะทุกสตางค์ และป้องกัน CSV Formula Injection
          </p>
        </div>
        <span className="rounded-full border border-emerald-400/30 bg-emerald-500/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-200">
          /api/analytics/export/*.csv
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#09090f]/55 p-3.5">
        {/* Filters for Cycle Logs Export */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-300">ตัวกรองรายรอบ:</span>
          <select
            aria-label="Export cycle logs timeframe"
            value={daysFilter}
            onChange={(e) => setDaysFilter(e.target.value)}
            className="sf-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">ทุกช่วงเวลา</option>
            <option value="30">30 วันล่าสุด</option>
            <option value="60">60 วันล่าสุด</option>
            <option value="90">90 วันล่าสุด</option>
          </select>
          <select
            aria-label="Export cycle logs source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="sf-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">ทุกแหล่งที่มา</option>
            <option value="BOOKING">เฉพาะคิวจอง (BOOKING)</option>
            <option value="SIMULATOR">เฉพาะหน้าร้าน/จำลอง (SIMULATOR)</option>
            <option value="SYNTHETIC_HISTORY">เฉพาะประวัติจำลอง (SYNTHETIC)</option>
          </select>
        </div>

        {/* 3 Export Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isExporting}
            onClick={() =>
              onExportCsv("cycle-logs", {
                days: resolvedDays,
                source: resolvedSource,
              })
            }
            className="rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-45"
          >
            {busyKey === "export-cycle-logs"
              ? "กำลังสร้างไฟล์..."
              : "⬇ รอบซักรายรายการ (CSV)"}
          </button>
          <button
            type="button"
            disabled={isExporting}
            onClick={() => onExportCsv("monthly-summary", { months: 12 })}
            className="rounded-xl border border-emerald-400/40 bg-emerald-500/18 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/28 disabled:opacity-45"
          >
            {busyKey === "export-monthly-summary"
              ? "กำลังสร้างไฟล์..."
              : "⬇ สรุปรายเดือน P&L (CSV)"}
          </button>
          <button
            type="button"
            disabled={isExporting}
            onClick={() => onExportCsv("maintenance-logs")}
            className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-45"
          >
            {busyKey === "export-maintenance-logs"
              ? "กำลังสร้างไฟล์..."
              : "⬇ ประวัติซ่อมบำรุง (CSV)"}
          </button>
        </div>
      </div>
    </section>
  );
}
