"use client";

import { useEffect, useState } from "react";

interface HoldCountdownProps {
  expiresAt: string | null;
}

function formatRemaining(expiresIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((new Date(expiresIso).getTime() - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Isolated 1-second TTL countdown badge so ticking only re-renders this tiny element
 * instead of re-rendering the entire booking page and all machine SVGs.
 */
export function HoldCountdown({ expiresAt }: HoldCountdownProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!expiresAt) {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  if (!expiresAt) {
    return null;
  }

  return (
    <div className="mt-3 flex items-center justify-between rounded-xl border border-amber-400/35 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200">
      <span className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-amber-400 sf-led-blinking" />
        เหลือเวลา Check-in (Redis TTL)
      </span>
      <span className="font-mono text-base font-bold tabular-nums text-amber-100">
        {formatRemaining(expiresAt, nowMs)}
      </span>
    </div>
  );
}
