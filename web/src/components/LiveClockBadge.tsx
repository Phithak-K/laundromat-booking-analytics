"use client";

import { memo, useEffect, useState } from "react";

const clockFormatter = new Intl.DateTimeFormat("th-TH", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "Asia/Bangkok",
});

const dateFormatter = new Intl.DateTimeFormat("th-TH", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Bangkok",
});

/**
 * Isolated 1-second real-time Thai wall-clock badge (`Asia/Bangkok`, UTC+7).
 * Keeps its own timer state so parent pages and SVG bays never re-render every second.
 */
function LiveClockBadgeInner() {
  const [nowMs, setNowMs] = useState<number | null>(null);

  useEffect(() => {
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (nowMs === null) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-xs tabular-nums text-slate-300">
        เวลาจริง --:--:--
      </span>
    );
  }

  const dt = new Date(nowMs);
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-3 py-1 text-xs tabular-nums text-cyan-100">
      <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 sf-led-blinking" />
      <span className="text-[11px] text-cyan-200/80">{dateFormatter.format(dt)}</span>
      <span className="font-mono font-bold text-white">{clockFormatter.format(dt)}</span>
      <span className="text-[10px] text-cyan-300/75">ICT</span>
    </span>
  );
}

export const LiveClockBadge = memo(LiveClockBadgeInner);
