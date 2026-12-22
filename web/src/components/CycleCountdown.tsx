"use client";

import { memo, useEffect, useState } from "react";

import { formatClockTime, formatDurationMmSs } from "@/lib/format";
import type { CycleTimingMode, IsoDateString } from "@/types/domain";

export interface CycleCountdownProps {
  estimatedFinishAt: IsoDateString;
  durationSecondsTotal: number;
  mode: CycleTimingMode;
}

/**
 * Isolated per-machine 1-second countdown synced directly to wall-clock `estimatedFinishAt`.
 */
function CycleCountdownInner({
  estimatedFinishAt,
  durationSecondsTotal,
  mode,
}: CycleCountdownProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const targetMs = new Date(estimatedFinishAt).getTime();
  const remainingSec = Number.isNaN(targetMs)
    ? 0
    : Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  const safeTotal = Math.max(1, durationSecondsTotal);
  const progressPct = Math.min(100, Math.max(0, Math.round(((safeTotal - remainingSec) / safeTotal) * 100)));

  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
      <span
        className={`rounded px-1 py-0.5 text-[9px] font-bold uppercase ${
          mode === "REALTIME"
            ? "bg-emerald-500/20 text-emerald-200"
            : "bg-violet-500/20 text-violet-200"
        }`}
      >
        {mode === "REALTIME" ? "REAL" : "DEMO"}
      </span>
      <span className="font-bold text-white">{formatDurationMmSs(remainingSec)}</span>
      <span className="text-[10px] text-cyan-200/75">
        ({progressPct}% · เสร็จ {formatClockTime(estimatedFinishAt)})
      </span>
    </span>
  );
}

export const CycleCountdown = memo(CycleCountdownInner);
