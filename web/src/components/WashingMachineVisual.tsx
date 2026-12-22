"use client";

import { memo, useId } from "react";
import type { CSSProperties } from "react";

import type { MachineStatus, MachineType } from "@/types/domain";

export interface WashingMachineVisualProps {
  machineType: MachineType;
  status: MachineStatus;
  drumRpm: number;
  waterTempC: number;
  powerWatts: number;
  cycleStage?: string;
  machineCode?: string;
  size?: "hero" | "compact";
}

interface ThermalPalette {
  label: string;
  primary: string;
  secondary: string;
  glow: string;
  badgeClass: string;
}

const STATUS_LED_COLORS: Record<MachineStatus, { dot: string; glow: string; text: string }> = {
  AVAILABLE: {
    dot: "#34d399",
    glow: "rgba(52, 211, 153, 0.55)",
    text: "text-emerald-300",
  },
  RESERVED: {
    dot: "#fbbf24",
    glow: "rgba(251, 191, 36, 0.55)",
    text: "text-amber-300",
  },
  RUNNING: {
    dot: "#38bdf8",
    glow: "rgba(56, 189, 248, 0.65)",
    text: "text-cyan-300",
  },
  WASH_COMPLETED: {
    dot: "#a78bfa",
    glow: "rgba(167, 139, 250, 0.6)",
    text: "text-violet-300",
  },
  OFFLINE: {
    dot: "#fb7185",
    glow: "rgba(251, 113, 133, 0.55)",
    text: "text-rose-300",
  },
  MAINTENANCE: {
    dot: "#94a3b8",
    glow: "rgba(148, 163, 184, 0.4)",
    text: "text-slate-300",
  },
};

function resolveThermalPalette(machineType: MachineType, waterTempC: number): ThermalPalette {
  if (machineType === "DRYER") {
    return {
      label: waterTempC >= 55 ? "HOT AIR" : "WARM AIR",
      primary: "#f97316",
      secondary: "#fbbf24",
      glow: "rgba(249, 115, 22, 0.34)",
      badgeClass: "bg-orange-500/15 text-orange-300 ring-orange-400/30",
    };
  }
  if (waterTempC >= 50) {
    return {
      label: "HOT",
      primary: "#f43f5e",
      secondary: "#fb923c",
      glow: "rgba(244, 63, 94, 0.34)",
      badgeClass: "bg-rose-500/15 text-rose-300 ring-rose-400/30",
    };
  }
  if (waterTempC >= 30) {
    return {
      label: "WARM",
      primary: "#f59e0b",
      secondary: "#fde047",
      glow: "rgba(245, 158, 11, 0.30)",
      badgeClass: "bg-amber-500/15 text-amber-300 ring-amber-400/30",
    };
  }
  return {
    label: "COLD",
    primary: "#06b6d4",
    secondary: "#38bdf8",
    glow: "rgba(6, 182, 212, 0.30)",
    badgeClass: "bg-cyan-500/15 text-cyan-300 ring-cyan-400/30",
  };
}

/**
 * Map real RPM (0 .. 1400+) to a smooth CSS rotation period in seconds.
 * Returns null when drum is stationary (0 RPM).
 */
function computeSpinDurationSeconds(drumRpm: number): number | null {
  const safeRpm = Number.isFinite(drumRpm) ? Math.max(0, drumRpm) : 0;
  if (safeRpm <= 0) {
    return null;
  }
  if (safeRpm < 100) {
    return Number((2.8 - (safeRpm / 100) * 0.9).toFixed(2));
  }
  if (safeRpm < 400) {
    return Number((1.8 - ((safeRpm - 100) / 300) * 0.95).toFixed(2));
  }
  if (safeRpm < 800) {
    return Number((0.8 - ((safeRpm - 400) / 400) * 0.38).toFixed(2));
  }
  const normalized = Math.min(1, (safeRpm - 800) / 600);
  return Number((0.38 - normalized * 0.22).toFixed(2));
}

function WashingMachineVisualInner({
  machineType,
  status,
  drumRpm,
  waterTempC,
  powerWatts,
  cycleStage,
  machineCode,
  size = "hero",
}: WashingMachineVisualProps) {
  const rawUid = useId();
  const uid = rawUid.replace(/:/g, "");

  const safeRpm = Math.max(0, Math.round(drumRpm));
  const safeTemp = Number.isFinite(waterTempC) ? waterTempC : 0;
  const safeWatts = Number.isFinite(powerWatts) ? Math.max(0, powerWatts) : 0;

  const spinDuration = computeSpinDurationSeconds(safeRpm);
  const isSpinning = spinDuration !== null;
  const isHighSpin = safeRpm >= 800;
  const isDryer = machineType === "DRYER";
  const isHotWash = !isDryer && safeTemp >= 50;
  const isCompact = size === "compact";

  const palette = resolveThermalPalette(machineType, safeTemp);
  const statusLed = STATUS_LED_COLORS[status];

  const chassisGradId = `sf-chassis-${uid}`;
  const bezelGradId = `sf-bezel-${uid}`;
  const interiorGradId = `sf-interior-${uid}`;
  const liquidGradId = `sf-liquid-${uid}`;
  const clipId = `sf-clip-${uid}`;

  const drumStyle: CSSProperties =
    spinDuration !== null
      ? ({
          "--sf-spin-duration": `${spinDuration}s`,
          transformOrigin: "140px 186px",
        } as CSSProperties)
      : { transformOrigin: "140px 186px" };

  const swirlStyle: CSSProperties = {
    transformOrigin: "140px 186px",
  };

  const machineSvg = (
    <div
      className={`w-full ${isCompact ? "max-w-[132px]" : "max-w-[260px]"} ${
        isHighSpin ? "sf-machine-shaking" : ""
      }`}
    >
      <svg
        viewBox="0 0 280 318"
        role="img"
        aria-label={`${machineType} ${machineCode ?? ""} status ${status}, ${safeRpm} RPM, ${safeTemp.toFixed(1)}°C, ${safeWatts.toFixed(0)} watts`}
        className="h-auto w-full"
      >
        <defs>
          <linearGradient id={chassisGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={isDryer ? "#2a2033" : "#1e2438"} />
            <stop offset="55%" stopColor={isDryer ? "#191524" : "#121626"} />
            <stop offset="100%" stopColor="#0c0f1c" />
          </linearGradient>

          <linearGradient id={bezelGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#475569" stopOpacity="0.85" />
            <stop offset="50%" stopColor="#1e293b" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#64748b" stopOpacity="0.7" />
          </linearGradient>

          <radialGradient id={interiorGradId} cx="50%" cy="45%" r="55%">
            <stop offset="0%" stopColor="#182034" />
            <stop offset="72%" stopColor="#0b1020" />
            <stop offset="100%" stopColor="#060812" />
          </radialGradient>

          <linearGradient id={liquidGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={palette.secondary} stopOpacity="0.62" />
            <stop offset="100%" stopColor={palette.primary} stopOpacity="0.82" />
          </linearGradient>

          <clipPath id={clipId}>
            <circle cx="140" cy="186" r="74" />
          </clipPath>
        </defs>

        {/* Feet */}
        <rect x="44" y="302" width="28" height="9" rx="4" fill="#0f172a" />
        <rect x="208" y="302" width="28" height="9" rx="4" fill="#0f172a" />

        {/* Outer Chassis */}
        <rect
          x="22"
          y="12"
          width="236"
          height="292"
          rx="24"
          fill={`url(#${chassisGradId})`}
          stroke={isDryer ? "rgba(251,146,60,0.25)" : "rgba(255,255,255,0.14)"}
          strokeWidth="1.5"
        />

        {/* Top Control Panel Separator */}
        <line
          x1="24"
          y1="78"
          x2="256"
          y2="78"
          stroke="rgba(255,255,255,0.10)"
          strokeWidth="1"
        />

        {/* Detergent Drawer / Lint Tray (Left) */}
        <rect
          x="38"
          y="28"
          width="52"
          height="34"
          rx="8"
          fill="rgba(255,255,255,0.04)"
          stroke="rgba(255,255,255,0.10)"
          strokeWidth="1"
        />
        <line
          x1="50"
          y1="45"
          x2="78"
          y2="45"
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Digital Telemetry Display (Center) */}
        <rect
          x="100"
          y="24"
          width="104"
          height="42"
          rx="9"
          fill="#060913"
          stroke="rgba(255,255,255,0.14)"
          strokeWidth="1"
        />
        <circle
          cx="112"
          cy="36"
          r="3.5"
          fill={statusLed.dot}
          className={
            status === "RUNNING" || status === "RESERVED" || isSpinning
              ? "sf-led-blinking"
              : ""
          }
        />
        <text
          x="121"
          y="39"
          fill="#94a3b8"
          fontSize="8.5"
          fontWeight="600"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {status.slice(0, 11)}
        </text>
        <text
          x="110"
          y="56"
          fill="#e2e8f0"
          fontSize="10"
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {isCompact
            ? `${machineCode ?? (isDryer ? "DRY" : "WSH")} · ${safeRpm}r`
            : `${safeRpm}r · ${safeTemp.toFixed(0)}° · ${Math.round(safeWatts)}W`}
        </text>

        {/* Control Dial (Right) */}
        <circle
          cx="228"
          cy="45"
          r="15"
          fill="#0d1222"
          stroke="rgba(255,255,255,0.18)"
          strokeWidth="1.5"
        />
        <circle
          cx="228"
          cy="45"
          r="9"
          fill="none"
          stroke={palette.primary}
          strokeOpacity="0.65"
          strokeWidth="1.5"
        />
        <line
          x1="228"
          y1="45"
          x2="228"
          y2="34"
          stroke="#e2e8f0"
          strokeWidth="1.8"
          strokeLinecap="round"
        />

        {/* Outer Porthole Ring */}
        <circle
          cx="140"
          cy="186"
          r="92"
          fill={`url(#${bezelGradId})`}
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="1.5"
        />
        <circle
          cx="140"
          cy="186"
          r="84"
          fill="none"
          stroke={isSpinning ? palette.primary : statusLed.dot}
          strokeOpacity={isSpinning ? "0.6" : "0.32"}
          strokeWidth="2.2"
        />

        {/* Porthole Dark Interior */}
        <circle cx="140" cy="186" r="74" fill={`url(#${interiorGradId})`} />

        {/* Clipped Drum Content */}
        <g clipPath={`url(#${clipId})`}>
          <g className={isSpinning ? "sf-drum-rotating" : ""} style={drumStyle}>
            <circle
              cx="140"
              cy="186"
              r="58"
              fill="none"
              stroke="rgba(148, 163, 184, 0.16)"
              strokeWidth="1.5"
              strokeDasharray="4 7"
            />
            <circle
              cx="140"
              cy="186"
              r="38"
              fill="none"
              stroke="rgba(148, 163, 184, 0.14)"
              strokeWidth="1.5"
              strokeDasharray="3 8"
            />

            {/* 3 Drum Lifter Blades */}
            <path
              d="M 135 114 L 145 114 L 148 156 L 132 156 Z"
              fill="rgba(148, 163, 184, 0.28)"
            />
            <path
              d="M 135 114 L 145 114 L 148 156 L 132 156 Z"
              fill="rgba(148, 163, 184, 0.28)"
              transform="rotate(120 140 186)"
            />
            <path
              d="M 135 114 L 145 114 L 148 156 L 132 156 Z"
              fill="rgba(148, 163, 184, 0.28)"
              transform="rotate(240 140 186)"
            />

            {/* Soft tumbling laundry shapes */}
            <ellipse
              cx="124"
              cy="206"
              rx="20"
              ry="12"
              fill="rgba(226, 232, 240, 0.15)"
              transform="rotate(-18 124 206)"
            />
            <ellipse
              cx="158"
              cy="198"
              rx="18"
              ry="11"
              fill="rgba(148, 163, 184, 0.16)"
              transform="rotate(24 158 198)"
            />

            {/* High-Speed Motion Blur Arcs (>= 800 RPM) */}
            {isHighSpin ? (
              <>
                <circle
                  cx="140"
                  cy="186"
                  r="66"
                  fill="none"
                  stroke={palette.secondary}
                  strokeOpacity="0.48"
                  strokeWidth="3"
                  strokeDasharray="46 32 18 28"
                  strokeLinecap="round"
                />
                <circle
                  cx="140"
                  cy="186"
                  r="49"
                  fill="none"
                  stroke="#ffffff"
                  strokeOpacity="0.22"
                  strokeWidth="2"
                  strokeDasharray="34 42"
                  strokeLinecap="round"
                />
              </>
            ) : null}

            {/* Center Hub */}
            <circle
              cx="140"
              cy="186"
              r="14"
              fill="#111827"
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="1.5"
            />
            <circle cx="140" cy="186" r="5" fill={palette.primary} fillOpacity="0.75" />
          </g>

          {/* Thermal / Liquid Overlay */}
          {isDryer ? (
            <g
              className={isSpinning ? "sf-heat-swirling" : ""}
              style={swirlStyle}
              opacity={isSpinning ? 0.9 : 0.35}
            >
              <path
                d="M 90 186 A 50 50 0 0 1 168 144"
                fill="none"
                stroke={palette.primary}
                strokeWidth="4"
                strokeLinecap="round"
                strokeOpacity="0.7"
              />
              <path
                d="M 190 186 A 50 50 0 0 1 112 228"
                fill="none"
                stroke={palette.secondary}
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeOpacity="0.65"
              />
              <path
                d="M 106 168 A 36 36 0 0 1 170 172"
                fill="none"
                stroke="#fed7aa"
                strokeWidth="2"
                strokeLinecap="round"
                strokeOpacity="0.5"
              />
            </g>
          ) : (
            <g opacity={status === "AVAILABLE" && !isSpinning ? 0.25 : 0.85}>
              <path
                className={isSpinning || isHotWash ? "sf-wave-sloshing" : ""}
                d="M 52 198 Q 86 186 120 198 T 188 198 T 240 198 L 240 272 L 52 272 Z"
                fill={`url(#${liquidGradId})`}
              />
              <path
                d="M 52 208 Q 92 200 132 208 T 228 208 L 228 272 L 52 272 Z"
                fill={palette.primary}
                fillOpacity="0.35"
              />
              {isHotWash ? (
                <g
                  className="sf-steam-rising"
                  stroke="#fecdd3"
                  strokeOpacity="0.6"
                  strokeWidth="1.6"
                  fill="none"
                  strokeLinecap="round"
                >
                  <path d="M 114 176 Q 110 164 116 154" />
                  <path d="M 140 172 Q 145 160 139 148" />
                  <path d="M 166 176 Q 162 164 168 154" />
                </g>
              ) : null}
            </g>
          )}

          {/* Glass Highlight */}
          <path
            d="M 86 148 A 66 66 0 0 1 168 124"
            fill="none"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </g>

        {/* Door Handle Accent */}
        <rect
          x="220"
          y="168"
          width="8"
          height="36"
          rx="4"
          fill="#64748b"
          stroke="rgba(255,255,255,0.25)"
          strokeWidth="1"
        />
      </svg>
    </div>
  );

  if (isCompact) {
    return <div className="flex items-center justify-center">{machineSvg}</div>;
  }

  return (
    <div className="sf-glass-elevated relative overflow-hidden rounded-2xl p-5">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-75"
        style={{
          background: `radial-gradient(circle at 50% 18%, ${palette.glow}, transparent 62%)`,
        }}
      />

      <div className="relative flex flex-col items-center">
        <div className="mb-3 flex w-full items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 font-mono font-semibold text-slate-100">
              {machineCode ?? (isDryer ? "DRYER" : "WASHER")}
            </span>
            <span className="text-[11px] font-medium text-slate-400">{machineType}</span>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${palette.badgeClass}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${isSpinning ? "sf-led-blinking" : ""}`}
              style={{ backgroundColor: palette.primary }}
            />
            {palette.label} · {safeTemp.toFixed(0)}°C
          </span>
        </div>

        {machineSvg}

        <div className="mt-4 grid w-full grid-cols-4 gap-2 text-center">
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-2 py-2">
            <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">RPM</p>
            <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-100">
              {safeRpm}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-2 py-2">
            <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Temp</p>
            <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-100">
              {safeTemp.toFixed(0)}°C
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-2 py-2">
            <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Power</p>
            <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-100">
              {Math.round(safeWatts)}W
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-2 py-2">
            <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Stage</p>
            <p className={`mt-0.5 truncate text-[11px] font-bold ${statusLed.text}`}>
              {cycleStage ?? status}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export const WashingMachineVisual = memo(WashingMachineVisualInner);
