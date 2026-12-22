"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import { ApiError, getApiBaseUrl, getHealth } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { HealthResponse } from "@/types/domain";

interface RoleCard {
  href: string;
  badge: string;
  title: string;
  description: string;
  cta: string;
  accentClass: string;
  badgeClass: string;
  ctaClass: string;
}

const ROLE_CARDS: RoleCard[] = [
  {
    href: "/book",
    badge: "Mobile-First PWA",
    title: "Customer Queue & Booking",
    description:
      "เลือกเครื่องซัก/อบ พรีวิวราคา ล็อกคิว 5 นาทีด้วย Redis TTL และควบคุมสถานะ Check-in จนถึงรับผ้าคืนจากช่อง BASKET/LOCKER",
    cta: "เปิดหน้าลูกค้า /book",
    accentClass: "from-cyan-400/50 via-sky-500/30 to-transparent",
    badgeClass: "bg-cyan-500/12 text-cyan-300 ring-cyan-400/30",
    ctaClass:
      "border-cyan-400/35 bg-cyan-500/15 text-cyan-100 hover:bg-cyan-500/25 hover:border-cyan-300/50",
  },
  {
    href: "/owner",
    badge: "Owner Dashboard",
    title: "Operations & NoSQL Analytics",
    description:
      "ติดตาม KPI, ตัวนับ cycle_count, ย้ายผ้าแบบ Graceful Turnover, สลับค่าไฟ FLAT/TOU, ดู Gross Margin และ Baseline Forecast 7 วัน",
    cta: "เปิดแดชบอร์ด /owner",
    accentClass: "from-violet-400/50 via-indigo-500/30 to-transparent",
    badgeClass: "bg-violet-500/12 text-violet-300 ring-violet-400/30",
    ctaClass:
      "border-violet-400/35 bg-violet-500/15 text-violet-100 hover:bg-violet-500/25 hover:border-violet-300/50",
  },
  {
    href: "/simulator",
    badge: "Virtual IoT Twin",
    title: "Machine Telemetry Simulator",
    description:
      "คุมและจำลองพร้อมกันหลายตู้ (Multi-Machine / Rush Hour) พร้อมถังซัก SVG หมุนตาม RPM จริง ยิงค่าไฟ/อุณหภูมิลง MongoDB Time-Series และ WebSocket Hub",
    cta: "เปิดตัวจำลอง /simulator",
    accentClass: "from-emerald-400/50 via-cyan-500/30 to-transparent",
    badgeClass: "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30",
    ctaClass:
      "border-emerald-400/35 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25 hover:border-emerald-300/50",
  },
];

export default function LandingPage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getHealth();
      setHealth(data);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Cannot reach backend API";
      setError(msg);
      setHealth(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  return (
    <AppShell
      title="Smart Laundromat Booking & Analytics"
      subtitle="ศูนย์ควบคุมระบบร้านสะดวกซักอัจฉริยะ — FastAPI + MongoDB 8 Replica Set (Change Streams, Time-Series, $jsonSchema) + Redis 7"
    >
      {/* Live Backend Health Panel */}
      <section className="sf-glass-elevated relative mb-8 overflow-hidden rounded-2xl p-5">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-cyan-400/50 via-indigo-400/50 to-violet-400/50"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Live Backend Health</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Target API:{" "}
              <code className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[11px] text-cyan-200">
                {getApiBaseUrl()}
              </code>
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {health ? (
              <StatusBadge status={health.status === "ok" ? "ok" : "degraded"} />
            ) : null}
            <button
              type="button"
              onClick={() => void loadHealth()}
              className="rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/[0.09]"
            >
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <p className="mt-4 text-xs text-slate-400">Checking /api/health...</p>
        ) : error ? (
          <div className="mt-4">
            <EmptyState
              tone="error"
              title="Backend API Unreachable"
              description={`${error} — Start the stack with 'docker compose up --build' and verify port 8001.`}
              onRetry={() => void loadHealth()}
            />
          </div>
        ) : health ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  MongoDB Replica Set
                </p>
                <span
                  className={`h-2 w-2 rounded-full ${
                    health.mongo.connected ? "bg-emerald-400" : "bg-rose-400"
                  }`}
                />
              </div>
              <p className="mt-1.5 text-sm font-semibold text-white">
                {health.mongo.connected ? "Connected" : "Disconnected"}
                {health.mongo.replica_set ? ` (${health.mongo.replica_set})` : ""}
              </p>
              <p className="mt-0.5 text-xs text-slate-400">
                Writable Primary:{" "}
                <span className={health.mongo.is_primary ? "text-emerald-300" : "text-amber-300"}>
                  {health.mongo.is_primary ? "Yes" : "No"}
                </span>
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Redis TTL Cache
                </p>
                <span
                  className={`h-2 w-2 rounded-full ${
                    health.redis.connected ? "bg-emerald-400" : "bg-rose-400"
                  }`}
                />
              </div>
              <p className="mt-1.5 text-sm font-semibold text-white">
                {health.redis.connected ? "Connected" : "Disconnected"}
              </p>
              <p className="mt-0.5 text-xs text-slate-400">
                {health.redis.detail ?? "Ready for SET NX EX hold locks"}
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  WebSocket Hub
                </p>
                <span className="h-2 w-2 rounded-full bg-cyan-400 sf-led-blinking" />
              </div>
              <p className="mt-1.5 text-sm font-semibold tabular-nums text-white">
                {health.websocket.active_connections} active client(s)
              </p>
              <p className="mt-0.5 text-xs tabular-nums text-slate-400">
                Checked: {formatDateTime(health.timestamp)}
              </p>
            </div>
          </div>
        ) : null}
      </section>

      {/* Role Switcher Cards */}
      <section className="grid gap-5 md:grid-cols-3">
        {ROLE_CARDS.map((card) => (
          <div
            key={card.href}
            className="sf-glass sf-glass-interactive group relative flex flex-col justify-between overflow-hidden rounded-2xl p-5 hover:-translate-y-0.5"
          >
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r ${card.accentClass}`}
            />

            <div>
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${card.badgeClass}`}
              >
                {card.badge}
              </span>
              <h2 className="mt-3.5 text-lg font-bold tracking-tight text-white">{card.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{card.description}</p>
            </div>

            <Link
              href={card.href}
              className={`mt-6 inline-flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${card.ctaClass}`}
            >
              <span>{card.cta}</span>
              <span
                aria-hidden="true"
                className="transition-transform duration-150 group-hover:translate-x-1"
              >
                →
              </span>
            </Link>
          </div>
        ))}
      </section>
    </AppShell>
  );
}
