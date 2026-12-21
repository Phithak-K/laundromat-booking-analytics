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
}

const ROLE_CARDS: RoleCard[] = [
  {
    href: "/book",
    badge: "Mobile-First PWA",
    title: "Customer Queue & Booking",
    description:
      "เลือกเครื่องซัก/อบ อุณหภูมิน้ำ และสร้างตั๋วจองผ่าน FastAPI + MongoDB (เตรียมพร้อมสำหรับ Redis TTL hold และ QR check-in)",
    cta: "Open /book",
  },
  {
    href: "/owner",
    badge: "Desktop Dashboard",
    title: "Owner Operations & Analytics",
    description:
      "ติดตาม KPI, สถานะเครื่องแบบสด, คิวตะกร้าพักผ้า (Holding Slots) และรายงานรายได้แยกตามอุณหภูมิน้ำ (Decimal128)",
    cta: "Open /owner",
  },
  {
    href: "/simulator",
    badge: "Virtual IoT",
    title: "Machine Telemetry Simulator",
    description:
      "ยิงข้อมูลจำลองกำลังไฟ อุณหภูมิ รอบปั่น และสถานะเครื่องเข้าสู่ MongoDB Time-Series collection และ WebSocket hub",
    cta: "Open /simulator",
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
      subtitle="เลือกมุมมองการทำงานและตรวจสอบการเชื่อมต่อ Backend (FastAPI + MongoDB 8 Replica Set + Redis 7)"
    >
      <section className="mb-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Live Backend Health</h2>
            <p className="text-xs text-slate-500">
              Target API: <code className="rounded bg-slate-100 px-1.5 py-0.5">{getApiBaseUrl()}</code>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {health ? (
              <StatusBadge status={health.status === "ok" ? "ok" : "degraded"} />
            ) : null}
            <button
              type="button"
              onClick={() => void loadHealth()}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <p className="mt-4 text-xs text-slate-500">Checking /api/health...</p>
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
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-500">MongoDB Replica Set</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {health.mongo.connected ? "Connected" : "Disconnected"}
                {health.mongo.replica_set ? ` (${health.mongo.replica_set})` : ""}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Primary: {health.mongo.is_primary ? "Yes" : "No"}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-500">Redis TTL Cache</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {health.redis.connected ? "Connected" : "Disconnected"}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {health.redis.detail ?? "Ready for TTL locks"}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-500">WebSocket Hub</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {health.websocket.active_connections} active client(s)
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Checked: {formatDateTime(health.timestamp)}
              </p>
            </div>
          </div>
        ) : null}
      </section>

      <section className="grid gap-5 md:grid-cols-3">
        {ROLE_CARDS.map((card) => (
          <div
            key={card.href}
            className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-sky-300"
          >
            <div>
              <span className="inline-block rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-700">
                {card.badge}
              </span>
              <h2 className="mt-3 text-lg font-bold text-slate-900">{card.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{card.description}</p>
            </div>
            <Link
              href={card.href}
              className="mt-5 inline-flex items-center justify-center rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
            >
              {card.cta}
            </Link>
          </div>
        ))}
      </section>
    </AppShell>
  );
}
