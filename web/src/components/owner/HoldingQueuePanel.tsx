"use client";

import { useState } from "react";
import type { FormEvent } from "react";

import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDateTime } from "@/lib/format";
import type { HoldingSlotCreate, HoldingSlotOut, HoldingSlotType } from "@/types/domain";

export interface HoldingQueuePanelProps {
  holdingSlots: HoldingSlotOut[];
  busyKey: string | null;
  onReleaseSlot: (slot: HoldingSlotOut, manualOverride: boolean) => void;
  onCreateSlot: (payload: HoldingSlotCreate) => Promise<boolean>;
}

export function HoldingQueuePanel({
  holdingSlots,
  busyKey,
  onReleaseSlot,
  onCreateSlot,
}: HoldingQueuePanelProps) {
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [slotCode, setSlotCode] = useState<string>("");
  const [slotType, setSlotType] = useState<HoldingSlotType>("BASKET");
  const [zone, setZone] = useState<string>("Front Basket Rack");

  async function handleAddSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!slotCode.trim() || !zone.trim()) {
      return;
    }
    const ok = await onCreateSlot({
      slot_code: slotCode.trim().toUpperCase(),
      slot_type: slotType,
      zone: zone.trim(),
    });
    if (ok) {
      setSlotCode("");
      setShowAddForm(false);
    }
  }

  return (
    <section className="sf-glass rounded-2xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">Holding Queue (Basket / Locker)</h2>
          <p className="text-xs text-slate-400">
            Polymorphic `holding_slots` (`BASKET` default · `LOCKER` PIN mode)
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          className="rounded-lg border border-violet-400/35 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-100 transition hover:bg-violet-500/25"
        >
          {showAddForm ? "ปิด" : "+ เพิ่มช่อง"}
        </button>
      </div>

      {showAddForm ? (
        <form
          onSubmit={(e) => void handleAddSubmit(e)}
          className="mt-3 space-y-2 rounded-xl border border-violet-400/25 bg-[#09090f]/75 p-3 text-xs"
        >
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] text-slate-400">รหัสช่อง (เช่น H-04 / L-03)</label>
              <input
                type="text"
                required
                placeholder="H-04"
                value={slotCode}
                onChange={(e) => setSlotCode(e.target.value)}
                className="sf-input mt-1 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400">ประเภท</label>
              <select
                value={slotType}
                onChange={(e) => {
                  const next = e.target.value as HoldingSlotType;
                  setSlotType(next);
                  setZone(next === "LOCKER" ? "Smart Locker Wall" : "Front Basket Rack");
                }}
                className="sf-input mt-1 w-full rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="BASKET">BASKET (ตะกร้า)</option>
                <option value="LOCKER">LOCKER (ตู้ PIN)</option>
              </select>
            </div>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              required
              placeholder="โซนจุดวาง"
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              className="sf-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={busyKey === "create-slot"}
              className="shrink-0 rounded-lg bg-violet-500 px-3 py-1.5 font-semibold text-white transition hover:bg-violet-400 disabled:opacity-50"
            >
              เพิ่ม
            </button>
          </div>
        </form>
      ) : null}

      <div className="mt-4 space-y-2.5">
        {holdingSlots.length === 0 ? (
          <EmptyState
            title="No holding slots"
            description="Click + เพิ่มช่อง above to register a holding slot."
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
