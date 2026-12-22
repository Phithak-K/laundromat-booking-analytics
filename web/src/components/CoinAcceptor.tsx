"use client";

import { memo } from "react";

import { formatThb } from "@/lib/format";
import type { PaymentMethod } from "@/types/domain";

export interface CoinAcceptorProps {
  requiredThb: number;
  insertedThb: number;
  paymentMethod: PaymentMethod;
  onChangePaymentMethod: (method: PaymentMethod) => void;
  onInsertAmount: (amount: number) => void;
  onExactInsert: () => void;
  onRefund: () => void;
  disabled?: boolean;
  compact?: boolean;
}

const DENOMINATIONS: ReadonlyArray<{
  amount: number;
  label: string;
  kind: "coin" | "note";
  cls: string;
}> = [
  {
    amount: 5,
    label: "+฿5",
    kind: "coin",
    cls: "border-slate-300/40 bg-slate-400/15 text-slate-100 hover:bg-slate-400/25",
  },
  {
    amount: 10,
    label: "+฿10",
    kind: "coin",
    cls: "border-amber-300/55 bg-gradient-to-br from-amber-400/25 to-slate-300/15 text-amber-100 hover:from-amber-400/35",
  },
  {
    amount: 20,
    label: "+฿20",
    kind: "note",
    cls: "border-emerald-400/45 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25",
  },
  {
    amount: 50,
    label: "+฿50",
    kind: "note",
    cls: "border-sky-400/45 bg-sky-500/15 text-sky-100 hover:bg-sky-500/25",
  },
  {
    amount: 100,
    label: "+฿100",
    kind: "note",
    cls: "border-rose-400/45 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25",
  },
];

function CoinAcceptorInner({
  requiredThb,
  insertedThb,
  paymentMethod,
  onChangePaymentMethod,
  onInsertAmount,
  onExactInsert,
  onRefund,
  disabled = false,
  compact = false,
}: CoinAcceptorProps) {
  const safeRequired = Math.max(0, requiredThb);
  const safeInserted = Math.max(0, insertedThb);
  const remaining = Math.max(0, safeRequired - safeInserted);
  const change = Math.max(0, safeInserted - safeRequired);
  const isPaid = safeRequired > 0 && safeInserted >= safeRequired;
  const pct =
    safeRequired > 0 ? Math.min(100, Math.round((safeInserted / safeRequired) * 100)) : 100;

  return (
    <div
      className={`rounded-xl border p-3.5 transition ${
        isPaid
          ? "border-emerald-400/40 bg-emerald-500/[0.08]"
          : "border-amber-400/25 bg-white/[0.025]"
      }`}
    >
      {/* Header + Payment Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${
              isPaid
                ? "bg-emerald-500/25 text-emerald-200"
                : "bg-amber-500/25 text-amber-200"
            }`}
          >
            ฿
          </span>
          <span className="text-xs font-bold text-white">
            ช่องหยอดเหรียญ / ชำระเงินหน้าร้าน
          </span>
        </div>

        <div className="inline-flex rounded-lg border border-white/10 bg-[#09090f]/75 p-0.5 text-[11px]">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChangePaymentMethod("COIN")}
            className={`rounded-md px-2 py-1 font-semibold transition ${
              paymentMethod === "COIN"
                ? "bg-amber-500/25 text-amber-100"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            หยอดเหรียญ
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChangePaymentMethod("QR_PROMPTPAY")}
            className={`rounded-md px-2 py-1 font-semibold transition ${
              paymentMethod === "QR_PROMPTPAY"
                ? "bg-cyan-500/25 text-cyan-100"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            QR PromptPay
          </button>
        </div>
      </div>

      {/* Digital Coin Counter LED Strip */}
      <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl border border-white/10 bg-[#060913] p-2.5 text-center tabular-nums">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400">ต้องหยอด</p>
          <p className="mt-0.5 font-mono text-sm font-bold text-white">
            {formatThb(safeRequired.toFixed(2))}
          </p>
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400">หยอดแล้ว</p>
          <p
            className={`mt-0.5 font-mono text-sm font-bold ${
              isPaid ? "text-emerald-300" : safeInserted > 0 ? "text-amber-300" : "text-slate-300"
            }`}
          >
            {formatThb(safeInserted.toFixed(2))}
          </p>
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400">
            {change > 0 ? "เงินทอน" : isPaid ? "สถานะ" : "ขาดอีก"}
          </p>
          <p
            className={`mt-0.5 font-mono text-sm font-bold ${
              change > 0
                ? "text-cyan-300"
                : isPaid
                  ? "text-emerald-300"
                  : "text-rose-300"
            }`}
          >
            {change > 0
              ? formatThb(change.toFixed(2))
              : isPaid
                ? "ครบแล้ว!"
                : formatThb(remaining.toFixed(2))}
          </p>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full transition-all duration-200 ${
            isPaid
              ? "bg-gradient-to-r from-emerald-400 to-cyan-400"
              : "bg-gradient-to-r from-amber-400 to-orange-400"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {/* Coin / Banknote Buttons OR QR PromptPay */}
      {paymentMethod === "COIN" ? (
        <div className="mt-3 space-y-2">
          <div className={`grid gap-1.5 ${compact ? "grid-cols-3" : "grid-cols-5"}`}>
            {DENOMINATIONS.map((d) => (
              <button
                key={d.amount}
                type="button"
                disabled={disabled}
                onClick={() => onInsertAmount(d.amount)}
                className={`rounded-xl border py-2 font-mono text-xs font-bold tabular-nums transition active:scale-95 disabled:opacity-40 ${d.cls}`}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              disabled={disabled || isPaid}
              onClick={onExactInsert}
              className="rounded-lg border border-cyan-400/35 bg-cyan-500/12 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-40"
            >
              หยอดพอดี ({formatThb(safeRequired.toFixed(2))})
            </button>

            {safeInserted > 0 ? (
              <button
                type="button"
                disabled={disabled}
                onClick={onRefund}
                className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-40"
              >
                คืนเหรียญ ({formatThb(safeInserted.toFixed(2))})
              </button>
            ) : (
              <span className="text-[11px] text-slate-400">
                กดหยอดเหรียญ/ธนบัตรจนครบเพื่อปลดล็อกปุ่มเริ่มทำงาน
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-400/25 bg-[#060913]/85 p-3">
          <div className="flex items-center gap-3">
            {/* Lightweight inline SVG PromptPay QR icon */}
            <svg
              viewBox="0 0 48 48"
              className="h-11 w-11 shrink-0 rounded-lg bg-white p-1"
              aria-hidden="true"
            >
              <rect x="4" y="4" width="14" height="14" fill="#0f172a" />
              <rect x="7" y="7" width="8" height="8" fill="#ffffff" />
              <rect x="9" y="9" width="4" height="4" fill="#0f172a" />
              <rect x="30" y="4" width="14" height="14" fill="#0f172a" />
              <rect x="33" y="7" width="8" height="8" fill="#ffffff" />
              <rect x="35" y="9" width="4" height="4" fill="#0f172a" />
              <rect x="4" y="30" width="14" height="14" fill="#0f172a" />
              <rect x="7" y="33" width="8" height="8" fill="#ffffff" />
              <rect x="9" y="35" width="4" height="4" fill="#0f172a" />
              <rect x="22" y="8" width="4" height="8" fill="#0f172a" />
              <rect x="22" y="20" width="8" height="4" fill="#0284c7" />
              <rect x="8" y="22" width="10" height="4" fill="#0f172a" />
              <rect x="34" y="22" width="10" height="4" fill="#0f172a" />
              <rect x="24" y="28" width="6" height="6" fill="#0f172a" />
              <rect x="34" y="32" width="10" height="12" fill="#0f172a" />
              <rect x="22" y="38" width="8" height="6" fill="#0f172a" />
            </svg>
            <div className="text-xs">
              <p className="font-bold text-cyan-200">PromptPay QR (Demo)</p>
              <p className="mt-0.5 text-[11px] tabular-nums text-slate-400">
                ยอดชำระตรงเป๊ะ {formatThb(safeRequired.toFixed(2))} (ไม่มีเงินทอน)
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={disabled || isPaid}
            onClick={onExactInsert}
            className="rounded-xl border border-cyan-400/45 bg-cyan-500/20 px-3 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30 disabled:opacity-45"
          >
            {isPaid ? "สแกนจ่ายครบแล้ว ✓" : `จำลองสแกนจ่าย (${formatThb(safeRequired.toFixed(2))})`}
          </button>
        </div>
      )}
    </div>
  );
}

export const CoinAcceptor = memo(CoinAcceptorInner);
