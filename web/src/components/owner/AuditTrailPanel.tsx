"use client";

import { useState } from "react";

import { formatDateTime } from "@/lib/format";
import type { AuditAction, AuditLogOut, AuditSeverity } from "@/types/domain";

const ACTION_META: Record<AuditAction, { label: string; badgeClass: string }> = {
  LOCKER_MANUAL_OVERRIDE: {
    label: "Manual Override (LOCKER)",
    badgeClass: "bg-rose-500/15 text-rose-200 ring-rose-400/40",
  },
  TARIFF_SETTINGS_UPDATED: {
    label: "เปลี่ยนค่าไฟ/ค่าน้ำ (FLAT/TOU)",
    badgeClass: "bg-amber-500/15 text-amber-200 ring-amber-400/35",
  },
  MAINTENANCE_RECORDED: {
    label: "บันทึกซ่อมบำรุง / รีเซ็ต",
    badgeClass: "bg-emerald-500/15 text-emerald-200 ring-emerald-400/35",
  },
  MACHINE_UPDATED: {
    label: "แก้ไขข้อมูลเครื่อง",
    badgeClass: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/35",
  },
  BOOKING_OWNER_CANCELLED: {
    label: "เจ้าของร้านยกเลิกคิวจอง",
    badgeClass: "bg-orange-500/15 text-orange-200 ring-orange-400/35",
  },
  SYSTEM_RECOVERY: {
    label: "กู้คืนระบบอัตโนมัติ (Crash Recovery)",
    badgeClass: "bg-violet-500/15 text-violet-200 ring-violet-400/40",
  },
};

const SEVERITY_BADGE: Record<AuditSeverity, string> = {
  HIGH: "bg-rose-500/20 text-rose-200 ring-rose-400/45",
  MEDIUM: "bg-amber-500/15 text-amber-200 ring-amber-400/35",
  INFO: "bg-slate-400/15 text-slate-200 ring-slate-300/30",
};

function formatChangeValue(val: unknown): string {
  if (val === null || val === undefined) {
    return "—";
  }
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val);
}

export interface AuditTrailPanelProps {
  logs: AuditLogOut[];
}

export function AuditTrailPanel({ logs }: AuditTrailPanelProps) {
  const [actionFilter, setActionFilter] = useState<string>("ALL");

  const filteredLogs =
    actionFilter === "ALL"
      ? logs
      : logs.filter((entry) => entry.action === actionFilter);

  return (
    <section className="sf-glass space-y-4 rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">
            Audit Trail — ประวัติการกระทำสำคัญฝั่งเจ้าของร้าน (`audit_logs`)
          </h2>
          <p className="text-xs text-slate-400">
            บันทึกอัตโนมัติแบบตรวจสอบย้อนหลังได้สำหรับ Manual Override ปลดล็อกตู้ LOCKER,
            การเปลี่ยนโหมดค่าไฟ FLAT/TOU, การบันทึกซ่อมบำรุง และการแก้ไขสถานะเครื่อง
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter audit trail by action"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="sf-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">ทุกเหตุการณ์ ({logs.length})</option>
            {(Object.keys(ACTION_META) as AuditAction[]).map((key) => (
              <option key={key} value={key}>
                {ACTION_META[key].label}
              </option>
            ))}
          </select>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] text-slate-300">
            GET /api/analytics/audit-logs
          </span>
        </div>
      </div>

      {filteredLogs.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-[#09090f]/45 p-6 text-center text-xs text-slate-400">
          ยังไม่มีรายการใน `audit_logs` — ลองเปลี่ยนโหมดค่าไฟ FLAT/TOU, บันทึกซ่อมบำรุง
          หรือกด Manual Override ปลดล็อกตู้ LOCKER แล้วประวัติจะปรากฏที่นี่ทันที
        </div>
      ) : (
        <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
          {filteredLogs.map((entry) => {
            const actionMeta = ACTION_META[entry.action];
            const changePairs = Object.entries(entry.changes);
            return (
              <div
                key={entry.id}
                className="rounded-xl border border-white/10 bg-[#09090f]/60 p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${SEVERITY_BADGE[entry.severity]}`}
                    >
                      {entry.severity}
                    </span>
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${actionMeta.badgeClass}`}
                    >
                      {actionMeta.label}
                    </span>
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {entry.target_type}:{entry.target_id}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] tabular-nums text-slate-400">
                    <span>
                      โดย <strong className="text-slate-200">{entry.actor}</strong>
                    </span>
                    <span>·</span>
                    <span>{formatDateTime(entry.created_at)}</span>
                  </div>
                </div>

                <p className="mt-2 font-medium text-slate-100">{entry.summary}</p>

                {changePairs.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {changePairs.map(([key, val]) => (
                      <span
                        key={key}
                        className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-slate-300"
                      >
                        <span className="text-slate-400">{key}:</span>{" "}
                        <span className="text-cyan-200">{formatChangeValue(val)}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
