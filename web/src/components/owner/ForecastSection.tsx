"use client";

import { formatDecimal, formatThb } from "@/lib/format";
import type { AnalyticsForecastOut, CongestionLevel, WeatherCondition } from "@/types/domain";

const CONGESTION_STYLES: Record<CongestionLevel, string> = {
  HIGH: "bg-rose-500/15 text-rose-200 ring-rose-400/35",
  MEDIUM: "bg-amber-500/15 text-amber-200 ring-amber-400/35",
  LOW: "bg-emerald-500/15 text-emerald-200 ring-emerald-400/35",
};

const WEATHER_META: Record<WeatherCondition, { label: string; badgeClass: string }> = {
  SUNNY: { label: "แดดออก (SUNNY)", badgeClass: "bg-amber-500/15 text-amber-200 ring-amber-400/30" },
  CLOUDY: { label: "ครึ้ม (CLOUDY)", badgeClass: "bg-slate-400/15 text-slate-200 ring-slate-300/30" },
  RAINY: { label: "ฝนตก (RAINY)", badgeClass: "bg-cyan-500/15 text-cyan-200 ring-cyan-400/35" },
};

export interface ForecastSectionProps {
  forecast: AnalyticsForecastOut;
  onQuickMaintenance?: (machineId: string) => void;
}

export function ForecastSection({ forecast, onQuickMaintenance }: ForecastSectionProps) {
  return (
    <section className="sf-glass space-y-5 rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">
            Baseline Statistical Forecast (MongoDB Aggregation + NumPy)
          </h2>
          <p className="text-xs tabular-nums text-slate-400">
            Weighted Moving Average + Day-of-Week Seasonality ± 1 SD จากข้อมูลย้อนหลัง{" "}
            <strong className="text-cyan-300">{forecast.history_days_used} วัน</strong> (
            <strong className="text-white">{forecast.total_cycles_analyzed} รอบ</strong> · `GET
            /api/analytics/forecast`)
          </p>
        </div>
        <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
          {forecast.method}
        </span>
      </div>

      <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200/90">
        <strong className="text-amber-200">Note:</strong> {forecast.caveat}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* 7-Day Revenue & Utility Trend */}
        <div className="lg:col-span-2 overflow-x-auto">
          <h3 className="mb-2.5 text-sm font-bold text-white">
            1. คาดการณ์รายได้และต้นทุนน้ำ-ไฟ 7 วันข้างหน้า
          </h3>
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Projected Rev</th>
                <th className="py-2 pr-3">Range (±1 SD)</th>
                <th className="py-2 pr-3">Utility Cost</th>
                <th className="py-2">Gross Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {forecast.next_7_days.map((day) => (
                <tr key={day.date} className="transition hover:bg-white/[0.025]">
                  <td className="py-2.5 pr-3 font-mono font-semibold text-slate-200">{day.date}</td>
                  <td className="py-2.5 pr-3 font-semibold text-white">
                    {formatThb(day.projected_revenue_thb)}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-400">
                    {formatThb(day.revenue_low_thb)} – {formatThb(day.revenue_high_thb)}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-300">
                    {formatThb(day.projected_utility_cost_thb)}
                  </td>
                  <td className="py-2.5 font-semibold text-emerald-300">
                    {formatThb(day.projected_gross_margin_thb)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Peak Hours + Maintenance Projections */}
        <div className="space-y-5">
          <div>
            <h3 className="mb-2.5 text-sm font-bold text-white">
              2. ช่วงเวลาพีค (Peak-Hour Demand)
            </h3>
            {forecast.peak_hours.length === 0 ? (
              <p className="text-xs text-slate-400">
                กด &quot;สร้างข้อมูลพยากรณ์ (60/90 วัน)&quot; ด้านบนเพื่อดูสถิติช่วงเวลาพีค
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {forecast.peak_hours.map((slot) => (
                  <span
                    key={`${slot.day_of_week}-${slot.hour}`}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold tabular-nums ring-1 ring-inset ${CONGESTION_STYLES[slot.congestion_level]}`}
                  >
                    <span>
                      {slot.day_label} {String(slot.hour).padStart(2, "0")}:00
                    </span>
                    <span className="opacity-75">({formatDecimal(slot.avg_bookings, 1)}/wk)</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <h3 className="mb-2.5 text-sm font-bold text-white">
              3. คาดการณ์รอบบำรุงรักษา (Maintenance)
            </h3>
            <div className="space-y-2">
              {forecast.maintenance_projections.map((item) => {
                const overdue =
                  item.cycles_since_maintenance >= item.maintenance_threshold_cycles;
                return (
                  <div
                    key={item.machine_code}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs tabular-nums ${
                      overdue
                        ? "border-rose-400/35 bg-rose-500/10"
                        : "border-white/10 bg-white/[0.025]"
                    }`}
                  >
                    <div>
                      <p className="font-mono font-semibold text-white">
                        {item.machine_code}{" "}
                        <span
                          className={`font-sans font-normal ${
                            overdue ? "text-rose-300" : "text-slate-400"
                          }`}
                        >
                          ({item.cycles_since_maintenance}/{item.maintenance_threshold_cycles})
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-400">
                        เฉลี่ย {formatDecimal(item.avg_cycles_per_day, 2)} รอบ/วัน · สะสม{" "}
                        {item.cycle_count}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-bold ${overdue ? "text-rose-300" : "text-cyan-300"}`}
                      >
                        {overdue
                          ? "ครบกำหนด!"
                          : item.estimated_days_remaining !== null
                            ? `~${item.estimated_days_remaining} วัน`
                            : "—"}
                      </span>
                      {onQuickMaintenance && item.machine_id ? (() => {
                        const targetId = item.machine_id;
                        return (
                          <button
                            type="button"
                            onClick={() => onQuickMaintenance(targetId)}
                            className="rounded-md border border-white/15 bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 transition hover:border-cyan-400/40 hover:text-cyan-200"
                          >
                            รีเซ็ต
                          </button>
                        );
                      })() : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Weather Demand Impact Breakdown */}
      {forecast.weather_impact.length > 0 ? (
        <div className="border-t border-white/10 pt-4">
          <h3 className="mb-3 text-sm font-bold text-white">
            4. ผลกระทบสภาพอากาศต่อปริมาณการใช้งาน &amp; ยอดเครื่องอบผ้า (`machine_cycle_logs`)
          </h3>
          <div className="grid gap-3 sm:grid-cols-3">
            {forecast.weather_impact.map((w) => {
              const meta = WEATHER_META[w.weather_condition];
              return (
                <div
                  key={w.weather_condition}
                  className="rounded-xl border border-white/10 bg-white/[0.025] p-3.5 text-xs tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${meta.badgeClass}`}
                    >
                      {meta.label}
                    </span>
                    <span className="text-[11px] text-slate-400">{w.days_observed} วัน</span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <div>
                      <p className="text-[10px] text-slate-400">เฉลี่ยต่อวัน</p>
                      <p className="font-mono text-sm font-bold text-white">
                        {formatDecimal(w.avg_cycles_per_day, 1)} รอบ
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">สัดส่วนเครื่องอบ</p>
                      <p className="font-mono text-sm font-bold text-orange-300">
                        {formatDecimal(w.dryer_share_pct, 1)}%
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 border-t border-white/10 pt-2 text-[11px] text-slate-300">
                    รายได้เฉลี่ย:{" "}
                    <strong className="text-emerald-300">
                      {formatThb(w.avg_daily_revenue_thb)} / วัน
                    </strong>
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
