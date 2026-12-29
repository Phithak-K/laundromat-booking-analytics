"use client";

import { LiveWeatherBadge } from "@/components/LiveWeatherBadge";
import type { CustomerUserOut } from "@/types/domain";

interface CustomerSessionBarProps {
  currentUser: CustomerUserOut | null;
  testingEmail: boolean;
  togglingEmailPref: boolean;
  onLogout: () => void;
  onSendTestEmail: () => void;
  onToggleEmailNotifications: (nextEnabled: boolean) => void;
}

export function CustomerSessionBar({
  currentUser,
  testingEmail,
  togglingEmailPref,
  onLogout,
  onSendTestEmail,
  onToggleEmailNotifications,
}: CustomerSessionBarProps) {
  const alertsOn = currentUser?.email_notifications_enabled ?? true;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <LiveWeatherBadge />
        {currentUser ? (
          <button
            type="button"
            onClick={onLogout}
            className="rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:border-rose-400/35 hover:text-rose-200"
          >
            ออกจากระบบ
          </button>
        ) : null}
      </div>

      {currentUser ? (
        <div className="sf-glass flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 text-xs">
          <div className="min-w-0">
            <p className="truncate font-semibold text-white">
              สวัสดีคุณ {currentUser.display_name}
            </p>
            <p
              className={`truncate text-[11px] ${
                alertsOn ? "text-emerald-300" : "text-slate-400"
              }`}
            >
              {alertsOn ? "แจ้งเตือนอีเมลเปิดอยู่ ✓" : "ปิดแจ้งเตือนอีเมลชั่วคราว"} ·{" "}
              {currentUser.email}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={togglingEmailPref}
              onClick={() => onToggleEmailNotifications(!alertsOn)}
              className={`rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                alertsOn
                  ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                  : "border-white/15 bg-white/[0.05] text-slate-300 hover:bg-white/[0.1]"
              }`}
            >
              {togglingEmailPref ? "กำลังบันทึก..." : alertsOn ? "ปิดเมล" : "เปิดเมล"}
            </button>
            <button
              type="button"
              disabled={testingEmail}
              onClick={onSendTestEmail}
              className="rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
            >
              {testingEmail ? "กำลังส่ง..." : "ทดสอบส่งเมล"}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
