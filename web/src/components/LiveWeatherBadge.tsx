"use client";

import { memo, useCallback, useEffect, useState } from "react";

import { getCurrentWeather } from "@/lib/api";
import type { LiveWeatherOut, WeatherCondition } from "@/types/domain";

const CONDITION_STYLES: Record<WeatherCondition, { dot: string; pill: string; label: string }> = {
  SUNNY: {
    dot: "bg-amber-400",
    pill: "border-amber-400/30 bg-amber-500/10 text-amber-100",
    label: "SUNNY",
  },
  CLOUDY: {
    dot: "bg-slate-300",
    pill: "border-slate-300/30 bg-slate-400/12 text-slate-100",
    label: "CLOUDY",
  },
  RAINY: {
    dot: "bg-cyan-400",
    pill: "border-cyan-400/35 bg-cyan-500/12 text-cyan-100",
    label: "RAINY",
  },
};

export interface LiveWeatherBadgeProps {
  onWeatherLoaded?: (weather: LiveWeatherOut) => void;
}

function LiveWeatherBadgeInner({ onWeatherLoaded }: LiveWeatherBadgeProps) {
  const [weather, setWeather] = useState<LiveWeatherOut | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const fetchWeather = useCallback(
    async (force = false) => {
      setRefreshing(true);
      try {
        const data = await getCurrentWeather(force);
        setWeather(data);
        onWeatherLoaded?.(data);
      } catch {
        // Keep badge silent if backend is momentarily unavailable
      } finally {
        setRefreshing(false);
      }
    },
    [onWeatherLoaded]
  );

  useEffect(() => {
    void fetchWeather(false);
  }, [fetchWeather]);

  if (!weather) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-slate-400">
        กำลังโหลดอากาศ...
      </span>
    );
  }

  const style = CONDITION_STYLES[weather.weather_condition];
  return (
    <button
      type="button"
      disabled={refreshing}
      onClick={() => void fetchWeather(true)}
      title={`OpenWeatherMap (${weather.source}${weather.cached ? " · Redis Cache" : " · Live"}) — คลิกเพื่อรีเฟรช`}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs tabular-nums transition hover:brightness-110 disabled:opacity-60 ${style.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
      <span className="font-semibold">{weather.city}</span>
      <span className="font-mono font-bold text-white">{weather.temp_c.toFixed(1)}°C</span>
      <span className="hidden sm:inline text-[11px] opacity-85">{weather.description}</span>
      <span className="rounded bg-white/10 px-1 py-0.5 font-mono text-[9px] font-bold">
        {weather.source === "openweather" ? (weather.cached ? "REDIS" : "LIVE") : "OFFLINE"}
      </span>
    </button>
  );
}

export const LiveWeatherBadge = memo(LiveWeatherBadgeInner);
