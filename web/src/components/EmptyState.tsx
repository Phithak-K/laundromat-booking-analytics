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
  const borderClass =
    tone === "error"
      ? "border-rose-200 bg-rose-50/70 text-rose-900"
      : "border-slate-200 bg-white text-slate-800";

  return (
    <div className={`rounded-xl border p-6 text-center ${borderClass}`}>
      <p className="text-sm font-semibold">{title}</p>
      <p className="mt-1 text-xs opacity-80">{description}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex items-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
        >
          Retry API Request
        </button>
      ) : null}
    </div>
  );
}
