import type {
  BookingStatus,
  HoldingSlotStatus,
  MachineStatus,
} from "@/types/domain";

type AnyStatus = MachineStatus | BookingStatus | HoldingSlotStatus | "ok" | "degraded";

const STATUS_STYLES: Record<AnyStatus, string> = {
  AVAILABLE: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  EMPTY: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  ok: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  RESERVED: "bg-amber-50 text-amber-800 ring-amber-600/20",
  CHECKED_IN: "bg-sky-50 text-sky-700 ring-sky-600/20",
  RUNNING: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  WASH_COMPLETED: "bg-violet-50 text-violet-700 ring-violet-600/20",
  MOVED_TO_HOLDING: "bg-orange-50 text-orange-800 ring-orange-600/20",
  OCCUPIED: "bg-orange-50 text-orange-800 ring-orange-600/20",
  COMPLETED: "bg-slate-100 text-slate-700 ring-slate-500/20",
  CANCELLED: "bg-rose-50 text-rose-700 ring-rose-600/20",
  EXPIRED: "bg-rose-50 text-rose-700 ring-rose-600/20",
  OFFLINE: "bg-rose-50 text-rose-700 ring-rose-600/20",
  MAINTENANCE: "bg-slate-200 text-slate-700 ring-slate-600/20",
  degraded: "bg-amber-50 text-amber-800 ring-amber-600/20",
};

interface StatusBadgeProps {
  status: AnyStatus;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const styleClass = STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${styleClass}`}
    >
      {status}
    </span>
  );
}
