import type {
  BookingStatus,
  HoldingSlotStatus,
  MachineStatus,
} from "@/types/domain";

type AnyStatus = MachineStatus | BookingStatus | HoldingSlotStatus | "ok" | "degraded";

const STATUS_STYLES: Record<AnyStatus, { pill: string; dot: string; pulse?: boolean }> = {
  AVAILABLE: {
    pill: "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30 shadow-[0_0_16px_-4px_rgba(16,185,129,0.45)]",
    dot: "bg-emerald-400",
  },
  EMPTY: {
    pill: "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30",
    dot: "bg-emerald-400",
  },
  ok: {
    pill: "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30 shadow-[0_0_16px_-4px_rgba(16,185,129,0.45)]",
    dot: "bg-emerald-400",
  },
  RESERVED: {
    pill: "bg-amber-500/15 text-amber-300 ring-amber-400/35 shadow-[0_0_16px_-4px_rgba(245,158,11,0.45)]",
    dot: "bg-amber-400",
    pulse: true,
  },
  CHECKED_IN: {
    pill: "bg-cyan-500/15 text-cyan-300 ring-cyan-400/35",
    dot: "bg-cyan-400",
  },
  RUNNING: {
    pill: "bg-indigo-500/20 text-indigo-200 ring-indigo-400/40 shadow-[0_0_18px_-4px_rgba(99,102,241,0.55)]",
    dot: "bg-cyan-300",
    pulse: true,
  },
  WASH_COMPLETED: {
    pill: "bg-violet-500/20 text-violet-200 ring-violet-400/40 shadow-[0_0_18px_-4px_rgba(139,92,246,0.5)]",
    dot: "bg-violet-400",
  },
  MOVED_TO_HOLDING: {
    pill: "bg-pink-500/15 text-pink-200 ring-pink-400/35 shadow-[0_0_16px_-4px_rgba(236,72,153,0.4)]",
    dot: "bg-pink-400",
  },
  OCCUPIED: {
    pill: "bg-amber-500/15 text-amber-200 ring-amber-400/35",
    dot: "bg-amber-400",
  },
  COMPLETED: {
    pill: "bg-white/[0.06] text-slate-300 ring-white/15",
    dot: "bg-slate-400",
  },
  CANCELLED: {
    pill: "bg-rose-500/15 text-rose-300 ring-rose-400/30",
    dot: "bg-rose-400",
  },
  EXPIRED: {
    pill: "bg-rose-500/15 text-rose-300 ring-rose-400/30",
    dot: "bg-rose-400",
  },
  OFFLINE: {
    pill: "bg-rose-500/15 text-rose-300 ring-rose-400/30",
    dot: "bg-rose-400",
  },
  MAINTENANCE: {
    pill: "bg-slate-500/20 text-slate-300 ring-slate-400/30",
    dot: "bg-slate-400",
  },
  degraded: {
    pill: "bg-amber-500/15 text-amber-300 ring-amber-400/35",
    dot: "bg-amber-400",
    pulse: true,
  },
};

interface StatusBadgeProps {
  status: AnyStatus;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const style = STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ring-1 ring-inset ${style.pill}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${style.dot} ${style.pulse ? "sf-led-blinking" : ""}`}
      />
      {status}
    </span>
  );
}
