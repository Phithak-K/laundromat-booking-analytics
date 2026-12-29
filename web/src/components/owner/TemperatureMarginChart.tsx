"use client";

import { formatDecimal, formatThb, parseDecimalDisplay } from "@/lib/format";
import type { TemperatureAnalyticsOut, WaterTemperature } from "@/types/domain";

const TEMP_BAR_GRADIENT: Record<WaterTemperature, string> = {
  COLD: "from-cyan-400 to-sky-500",
  WARM: "from-amber-400 to-orange-500",
  HOT: "from-rose-400 to-orange-500",
};

export interface TemperatureMarginChartProps {
  tempAnalytics: TemperatureAnalyticsOut | null;
}

export function TemperatureMarginChart({ tempAnalytics }: TemperatureMarginChartProps) {
  const maxTempRevenue =
    tempAnalytics?.items.reduce(
      (maxVal, item) => Math.max(maxVal, parseDecimalDisplay(item.gross_revenue_thb)),
      0
    ) ?? 0;

  return (
    <section className="sf-glass lg:col-span-2 rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">
            Revenue vs. Actual Utility Cost &amp; Gross Margin by Temperature
          </h2>
          <p className="text-xs text-slate-400">
            เปรียบเทียบค่าไฟจริง (Telemetry kWh) + ค่าน้ำประเมิน แยกตาม `COLD` / `WARM` / `HOT`
          </p>
        </div>
        <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-400/30">
          Pipeline: {tempAnalytics?.pipeline_status ?? "live"}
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
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                  <span className="font-bold text-white">
                    {item.water_temp}{" "}
                    <span className="font-normal text-slate-400">
                      ({item.booking_count} cycles · {formatDecimal(item.actual_kwh, 2)} kWh)
                    </span>
                  </span>
                  <span className="text-slate-300">
                    Rev {formatThb(item.gross_revenue_thb)} − Util{" "}
                    {formatThb(item.actual_utility_cost_thb)} ={" "}
                    <strong className="text-emerald-300">
                      Gross Margin {formatThb(item.gross_margin_thb)}
                    </strong>
                  </span>
                </div>
                <div className="h-3 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className={`h-full rounded-full bg-gradient-to-r transition-all duration-300 ${TEMP_BAR_GRADIENT[item.water_temp]}`}
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            );
          })}
          <p className="pt-1 text-xs text-slate-400">{tempAnalytics.methodology_note}</p>
        </div>
      ) : null}
    </section>
  );
}
