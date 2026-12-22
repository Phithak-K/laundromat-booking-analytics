"use client";

import { useState } from "react";
import type { FormEvent } from "react";

import {
  ApiError,
  loginCustomer,
  registerCustomer,
  setStoredCustomerToken,
} from "@/lib/api";
import type { CustomerUserOut } from "@/types/domain";

export interface CustomerAuthGateProps {
  onAuthenticated: (user: CustomerUserOut) => void;
}

export function CustomerAuthGate({ onAuthenticated }: CustomerAuthGateProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState<string>("");
  const [displayName, setDisplayName] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res =
        mode === "register"
          ? await registerCustomer({
              email: email.trim(),
              display_name: displayName.trim(),
              password,
            })
          : await loginCustomer({
              email: email.trim(),
              password,
            });
      setStoredCustomerToken(res.access_token);
      setPassword("");
      onAuthenticated(res.user);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "ไม่สามารถยืนยันตัวตนได้";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="sf-glass-elevated relative space-y-4 overflow-hidden rounded-2xl p-5"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-cyan-400/70 via-indigo-400/60 to-violet-400/50"
      />

      <div className="space-y-1">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200 ring-1 ring-inset ring-cyan-400/30">
          จำเป็นต้องเข้าสู่ระบบก่อนจองคิว
        </span>
        <h2 className="pt-1 text-base font-bold text-white">
          {mode === "login" ? "เข้าสู่ระบบลูกค้า SpinFlow" : "สมัครสมาชิกเพื่อรับแจ้งเตือนอีเมล"}
        </h2>
        <p className="text-xs leading-relaxed text-slate-400">
          ใช้อีเมลจริงของคุณเพื่อรับการแจ้งเตือนอัตโนมัติจาก{" "}
          <strong className="text-cyan-200">SpinFlow Smart Laundromat</strong>{" "}
          ตอนจองสำเร็จ, เริ่มซัก, ซักเสร็จ และรหัส PIN ตู้ล็อกเกอร์ 4 หลัก
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#09090f]/75 p-1 text-xs">
        <button
          type="button"
          onClick={() => {
            setMode("login");
            setError(null);
          }}
          className={`rounded-lg py-2 font-semibold transition ${
            mode === "login"
              ? "bg-cyan-500/20 text-cyan-100 ring-1 ring-inset ring-cyan-400/35"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          เข้าสู่ระบบ
        </button>
        <button
          type="button"
          onClick={() => {
            setMode("register");
            setError(null);
          }}
          className={`rounded-lg py-2 font-semibold transition ${
            mode === "register"
              ? "bg-indigo-500/25 text-indigo-100 ring-1 ring-inset ring-indigo-400/35"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          สมัครสมาชิกใหม่
        </button>
      </div>

      {error ? (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      ) : null}

      <div className="space-y-3">
        <div>
          <label htmlFor="auth-email" className="block text-xs font-semibold text-slate-300">
            อีเมลสำหรับรับแจ้งเตือน
          </label>
          <input
            id="auth-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@gmail.com"
            className="sf-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm"
          />
        </div>

        {mode === "register" ? (
          <div>
            <label htmlFor="auth-name" className="block text-xs font-semibold text-slate-300">
              ชื่อเล่น / ชื่อที่ใช้แสดงบนตั๋วจอง
            </label>
            <input
              id="auth-name"
              type="text"
              required
              minLength={2}
              maxLength={60}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="เช่น คุณพิทักษ์"
              className="sf-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>
        ) : null}

        <div>
          <label htmlFor="auth-pass" className="block text-xs font-semibold text-slate-300">
            รหัสผ่าน {mode === "register" ? "(อย่างน้อย 6 ตัวอักษร)" : ""}
          </label>
          <input
            id="auth-pass"
            type="password"
            required
            minLength={mode === "register" ? 6 : 1}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="sf-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 px-4 py-3 text-sm font-semibold text-white transition hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-45"
      >
        {submitting
          ? "กำลังดำเนินการ..."
          : mode === "login"
            ? "เข้าสู่ระบบเพื่อจองคิว"
            : "สมัครสมาชิก & เปิดรับแจ้งเตือนเมล"}
      </button>
    </form>
  );
}
