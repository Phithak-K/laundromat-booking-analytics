interface EmptyStateProps {
  title: string;
  description: string;
  tone?: "neutral" | "error";
  onRetry?: () => void;
}

export function EmptyState({
  title,
  description,
  tone = "neutral",
  onRetry,
}: EmptyStateProps) {
  const styleClass =
    tone === "error"
      ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
      : "border-white/10 bg-white/[0.03] text-slate-200";

  return (
    <div className={`rounded-2xl border p-6 text-center ${styleClass}`}>
      <p className="text-sm font-semibold">{title}</p>
      <p className="mt-1.5 text-xs text-slate-400">{description}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex items-center rounded-xl border border-white/15 bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
        >
          Retry API Request
        </button>
      ) : null}
    </div>
  );
}
