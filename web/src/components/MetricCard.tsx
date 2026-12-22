interface MetricCardProps {
  label: string;
  value: string;
  helper?: string;
  accent?: "cyan" | "emerald" | "violet" | "amber";
}

const ACCENT_TOP_BAR: Record<NonNullable<MetricCardProps["accent"]>, string> = {
  cyan: "from-cyan-400/60 via-indigo-400/40 to-transparent",
  emerald: "from-emerald-400/60 via-cyan-400/40 to-transparent",
  violet: "from-violet-400/60 via-indigo-400/40 to-transparent",
  amber: "from-amber-400/60 via-orange-400/40 to-transparent",
};

export function MetricCard({
  label,
  value,
  helper,
  accent = "cyan",
}: MetricCardProps) {
  return (
    <div className="sf-glass sf-glass-interactive relative overflow-hidden rounded-2xl p-4">
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r ${ACCENT_TOP_BAR[accent]}`}
      />
      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums text-white">{value}</p>
      {helper ? <p className="mt-1.5 text-xs tabular-nums text-slate-400">{helper}</p> : null}
    </div>
  );
}
