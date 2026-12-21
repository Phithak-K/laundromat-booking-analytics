"use client";

import { useCallback, useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { MetricCard } from "@/components/MetricCard";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  getAnalyticsSummary,
  getRevenueByTemperature,
  listHoldingSlots,
  listMachines,
} from "@/lib/api";
import { formatDateTime, formatThb, parseDecimalDisplay } from "@/lib/format";
import type {
  AnalyticsSummaryOut,
  HoldingSlotOut,
  MachineOut,
  TemperatureAnalyticsOut,
} from "@/types/domain";

export default function OwnerDashboardPage() {
  const [summary, setSummary] = useState<AnalyticsSummaryOut | null>(null);
  const [tempAnalytics, setTempAnalytics] = useState<TemperatureAnalyticsOut | null>(null);
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [holdingSlots, setHoldingSlots] = useState<HoldingSlotOut[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summaryRes, tempRes, machinesRes, slotsRes] = await Promise.all([
        getAnalyticsSummary(),
        getRevenueByTemperature(),
        listMachines(),
        listHoldingSlots(),
      ]);
      setSummary(summaryRes);
      setTempAnalytics(tempRes);
      setMachines(machinesRes);
      setHoldingSlots(slotsRes);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Unable to load owner dashboard data";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const maxTempRevenue =
    tempAnalytics?.items.reduce(
      (maxVal, item) => Math.max(maxVal, parseDecimalDisplay(item.gross_revenue_thb)),
      0
    ) ?? 0;

  return (
    <AppShell
      title="Owner Operations & NoSQL Analytics"
      subtitle="Desktop dashboard shell — ดึงข้อมูลสดจาก FastAPI + MongoDB Aggregation Pipelines"
    >
      <div className="mb-5 flex items-center justify-between">
        <p className="text-xs text-slate-500">
          {summary ? `Snapshot at ${formatDateTime(summary.generated_at)}` : "Waiting for API..."}
        </p>
        <button
          type="button"
          onClick={() => void loadDashboard()}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          Refresh Dashboard
        </button>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading dashboard metrics from /api/analytics, /api/machines, and /api/holding-slots...
        </div>
      ) : error ? (
        <EmptyState
          tone="error"
          title="Owner Dashboard API Error"
          description={error}
          onRetry={() => void loadDashboard()}
        />
      ) : (
        <div className="space-y-6">
          {/* KPI Row */}
          {summary ? (
            <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="Machines Ready"
                value={`${summary.available_machines} / ${summary.total_machines}`}
                helper="AVAILABLE out of total fleet"
              />
              <MetricCard
                label="Active Bookings"
                value={String(summary.active_bookings)}
                helper={`Holding occupied: ${summary.occupied_holding_slots}`}
              />
              <MetricCard
                label="Gross Revenue (Decimal128)"
                value={formatThb(summary.gross_revenue_thb)}
                helper={`Est. energy cost: ${formatThb(summary.estimated_energy_cost_thb)}`}
              />
              <MetricCard
                label="Telemetry Points (24h)"
                value={String(summary.telemetry_points_24h)}
                helper="Stored in Time-Series collection"
              />
            </section>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-3">
            {/* Machine Fleet Status */}
            <section className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">Machine Fleet Status</h2>
              <p className="text-xs text-slate-500">เอกสารจาก collection `machines`</p>

              {machines.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No machines registered"
                    description="Seed starter machines or create one via POST /api/machines."
                  />
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-2 pr-3">Code</th>
                        <th className="py-2 pr-3">Type / Cap</th>
                        <th className="py-2 pr-3">Base Price</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2">Updated</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {machines.map((machine) => (
                        <tr key={machine.id}>
                          <td className="py-2.5 pr-3 font-semibold text-slate-900">
                            {machine.code}
                            <div className="text-xs font-normal text-slate-500">{machine.label}</div>
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-700">
                            {machine.machine_type} · {machine.capacity_kg} kg
                          </td>
                          <td className="py-2.5 pr-3 font-medium text-slate-900">
                            {formatThb(machine.pricing.base_price_thb)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <StatusBadge status={machine.status} />
                          </td>
                          <td className="py-2.5 text-xs text-slate-500">
                            {formatDateTime(machine.updated_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Virtual Holding Basket & Locker Queue */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">Holding Queue (Basket / Locker)</h2>
              <p className="text-xs text-slate-500">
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
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-3"
                    >
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="text-sm font-semibold text-slate-900">{slot.slot_code}</p>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              slot.slot_type === "LOCKER"
                                ? "bg-indigo-50 text-indigo-700"
                                : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {slot.slot_type}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500">
                          {slot.customer_alias ?? slot.zone}
                        </p>
                        {slot.slot_type === "LOCKER" && slot.has_pin ? (
                          <p className="mt-0.5 text-[11px] text-indigo-700">
                            PIN active · expires {formatDateTime(slot.pin_expires_at)}
                          </p>
                        ) : null}
                      </div>
                      <StatusBadge status={slot.status} />
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          {/* Revenue by Water Temperature Chart Shell */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Revenue vs. Energy Cost by Water Temperature
                </h2>
                <p className="text-xs text-slate-500">
                  Scaffold chart shell powered by GET /api/analytics/revenue-by-temperature
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                Pipeline: {tempAnalytics?.pipeline_status ?? "scaffold"}
              </span>
            </div>

            {tempAnalytics ? (
              <div className="mt-5 space-y-4">
                {tempAnalytics.items.map((item) => {
                  const revenueNum = parseDecimalDisplay(item.gross_revenue_thb);
                  const widthPct =
                    maxTempRevenue > 0 ? Math.max(6, Math.round((revenueNum / maxTempRevenue) * 100)) : 4;

                  return (
                    <div key={item.water_temp} className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-900">
                          {item.water_temp} ({item.booking_count} bookings)
                        </span>
                        <span className="text-slate-600">
                          Revenue {formatThb(item.gross_revenue_thb)} · Energy{" "}
                          {formatThb(item.estimated_energy_cost_thb)} · Est. Margin{" "}
                          <strong className="text-emerald-700">
                            {formatThb(item.estimated_margin_thb)}
                          </strong>
                        </span>
                      </div>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-sky-600 transition-all"
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
                <p className="pt-2 text-xs text-slate-500">{tempAnalytics.todo_note}</p>
              </div>
            ) : null}

            {summary && summary.todo_notes.length > 0 ? (
              <div className="mt-5 rounded-xl bg-slate-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Next-Phase NoSQL Analytics TODOs
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-slate-600">
                  {summary.todo_notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      )}
    </AppShell>
  );
}
