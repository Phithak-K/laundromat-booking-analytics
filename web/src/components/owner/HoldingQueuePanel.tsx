"use client";

import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDateTime } from "@/lib/format";
import type { HoldingSlotOut } from "@/types/domain";

export interface HoldingQueuePanelProps {
  holdingSlots: HoldingSlotOut[];
  busyKey: string | null;
  onReleaseSlot: (slot: HoldingSlotOut, manualOverride: boolean) => void;
}

export function HoldingQueuePanel({
  holdingSlots,
  busyKey,
  onReleaseSlot,
}: HoldingQueuePanelProps) {
  return (
    <section className="sf-glass rounded-2xl p-5">
      <h2 className="text-base font-bold text-white">Holding Queue (Basket / Locker)</h2>
      <p className="text-xs text-slate-400">
        Polymorphic `holding_slots` (`BASKET` default · `LOCKER` PIN mode)
      </p>

      <div className="mt-4 space-y-2.5">
        {holdingSlots.length === 0 ? (
          <EmptyState
            title="No holding slots"
            description="Create holding slots via POST /api/holding-slots."
          />
        ) : (
          holdingSlots.map((slot) => (
            <div
              key={slot.id}
              className="space-y-2 rounded-xl border border-white/10 bg-white/[0.025] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5">
                    <p className="font-mono text-sm font-semibold text-white">{slot.slot_code}</p>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
                        slot.slot_type === "LOCKER"
                          ? "bg-violet-500/15 text-violet-200 ring-violet-400/30"
                          : "bg-white/[0.06] text-slate-300 ring-white/15"
                      }`}
                    >
                      {slot.slot_type}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {slot.customer_alias ?? slot.zone}
                  </p>
                  {slot.slot_type === "LOCKER" && slot.has_pin ? (
                    <p className="mt-0.5 text-[11px] tabular-nums text-violet-300">
                      PIN active · expires {formatDateTime(slot.pin_expires_at)}
                    </p>
                  ) : null}
                </div>
                <StatusBadge status={slot.status} />
              </div>

              {slot.status === "OCCUPIED" ? (
                <button
                  type="button"
                  disabled={busyKey === slot.slot_code}
                  onClick={() => onReleaseSlot(slot, slot.slot_type === "LOCKER")}
                  className="w-full rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/[0.1] disabled:opacity-50"
                >
                  {slot.slot_type === "LOCKER"
                    ? "Owner Manual Override (ปลดล็อกตู้)"
                    : "ยืนยันส่งคืนผ้า (Release Basket)"}
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
