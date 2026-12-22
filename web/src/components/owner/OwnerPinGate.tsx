"use client";

import { useState } from "react";
import type { FormEvent } from "react";

import { ApiError, setStoredOwnerPasscode, verifyOwnerPasscode } from "@/lib/api";

export interface OwnerPinGateProps {
  enforceOwnerAuth: boolean;
  onUnlocked: () => void;
}

export function OwnerPinGate({ enforceOwnerAuth, onUnlocked }: OwnerPinGateProps) {
  const [passcode, setPasscode] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passcode.trim()) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await verifyOwnerPasscode(passcode.trim());
      setStoredOwnerPasscode(passcode.trim());
      setPasscode("");
      onUnlocked();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Verification failed";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="sf-glass-elevated relative space-y-4 overflow-hidden rounded-2xl p-6"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-violet-400/70 via-cyan-400/60 to-transparent"
        />

        <div className="space-y-1">
          <span className="inline-flex items-center rounded-full bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-violet-200 ring-1 ring-inset ring-violet-400/30">
            {enforceOwnerAuth ? "Strict Owner Auth Enabled" : "Owner PIN Gate (Demo)"}
          </span>
          <h2 className="pt-1 text-lg font-bold text-white">ยืนยันรหัสผ่านเจ้าของร้าน</h2>
          <p className="text-xs leading-relaxed text-slate-400">
            ตรวจสอบรหัสผ่านผ่าน Backend (<code className="text-cyan-300">POST /api/settings/verify-owner</code>{" "}
            ด้วย <code className="text-cyan-300">hmac.compare_digest</code>) และแนบหัวข้อ{" "}
            <code className="text-cyan-300">X-Owner-Passcode</code> อัตโนมัติ
          </p>
        </div>

        {error ? (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
            {error}
          </div>
        ) : null}

        <div>
          <label htmlFor="owner-pin-input" className="block text-xs font-semibold text-slate-300">
            รหัสเจ้าของร้าน (ค่าเริ่มต้นเดโม่: <span className="font-mono text-cyan-300">1234</span>)
          </label>
          <input
            id="owner-pin-input"
            type="password"
            inputMode="numeric"
            autoFocus
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="กรอกรหัส 4 หลัก (เช่น 1234)"
            className="sf-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 font-mono text-base tracking-[0.25em]"
          />
        </div>

        <button
          type="submit"
          disabled={submitting || passcode.trim().length < 4}
          className="w-full rounded-xl bg-gradient-to-r from-violet-500 to-cyan-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:from-violet-400 hover:to-cyan-400 disabled:opacity-45"
        >
          {submitting ? "กำลังตรวจสอบ..." : "ปลดล็อกแดชบอร์ดเจ้าของร้าน"}
        </button>
      </form>
    </div>
  );
}
