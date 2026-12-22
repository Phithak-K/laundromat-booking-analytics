"use client";

import { memo } from "react";

import { StatusBadge } from "@/components/StatusBadge";
import { WashingMachineVisual } from "@/components/WashingMachineVisual";
import { formatThb, parseDecimalDisplay } from "@/lib/format";
import type {
  MachineOut,
  MachineType,
  TelemetryRecordOut,
} from "@/types/domain";

export interface ShopFloorBayProps {
  machines: MachineOut[];
  selectedMachineId?: string;
  onSelectMachine?: (machine: MachineOut) => void;
  selectableOnlyAvailable?: boolean;
  filterType?: "ALL" | MachineType;
  telemetryByMachine?: Record<string, TelemetryRecordOut>;
  compactLayout?: boolean;
}

function resolveBayMotion(
  machine: MachineOut,
  liveTelemetry: TelemetryRecordOut | undefined
): { rpm: number; tempC: number; watts: number } {
  if (liveTelemetry) {
    return {
      rpm: liveTelemetry.drum_rpm,
      tempC: parseDecimalDisplay(liveTelemetry.water_temp_c),
      watts: parseDecimalDisplay(liveTelemetry.power_watts),
    };
  }
  if (machine.status === "RUNNING") {
    return {
      rpm: machine.machine_type === "DRYER" ? 55 : 220,
      tempC: machine.machine_type === "DRYER" ? 55 : 38,
      watts: machine.machine_type === "DRYER" ? 3600 : 1200,
    };
  }
  return {
    rpm: 0,
    tempC: machine.machine_type === "DRYER" ? 35 : 27,
    watts: 0,
  };
}

interface ZoneSectionProps {
  zoneTitle: string;
  zoneSubtitle: string;
  zoneType: MachineType;
  machines: MachineOut[];
  selectedMachineId?: string;
  onSelectMachine?: (machine: MachineOut) => void;
  selectableOnlyAvailable?: boolean;
  telemetryByMachine?: Record<string, TelemetryRecordOut>;
  compactLayout?: boolean;
}

function ZoneSection({
  zoneTitle,
  zoneSubtitle,
  zoneType,
  machines,
  selectedMachineId,
  onSelectMachine,
  selectableOnlyAvailable,
  telemetryByMachine,
  compactLayout,
}: ZoneSectionProps) {
  if (machines.length === 0) {
    return null;
  }

  const availableCount = machines.filter((m) => m.status === "AVAILABLE").length;
  const isDryerZone = zoneType === "DRYER";

  const gridClass = compactLayout
    ? "grid-cols-2"
    : isDryerZone
      ? "grid-cols-2 sm:grid-cols-2 lg:grid-cols-2"
      : "grid-cols-2 sm:grid-cols-2 lg:grid-cols-4";

  return (
    <div
      className={`sf-glass relative overflow-hidden rounded-2xl p-4 ${
        isDryerZone ? "border-orange-400/20" : "border-cyan-400/20"
      }`}
    >
      {/* Top Zone Accent Strip */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r ${
          isDryerZone
            ? "from-orange-400/70 via-amber-400/50 to-transparent"
            : "from-cyan-400/70 via-indigo-400/50 to-transparent"
        }`}
      />

      {/* Zone Sign Header (like physical overhead shop sign) */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex h-6 items-center rounded-md px-2 text-[10px] font-bold uppercase tracking-wider ring-1 ring-inset ${
              isDryerZone
                ? "bg-orange-500/15 text-orange-300 ring-orange-400/30"
                : "bg-cyan-500/15 text-cyan-300 ring-cyan-400/30"
            }`}
          >
            {isDryerZone ? "DRYER ZONE" : "WASHER ZONE"}
          </span>
          <div>
            <h3 className="text-sm font-bold text-white">{zoneTitle}</h3>
            {!compactLayout ? (
              <p className="text-[11px] text-slate-400">{zoneSubtitle}</p>
            ) : null}
          </div>
        </div>

        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-slate-300">
          ว่าง <strong className="text-emerald-300">{availableCount}</strong> / {machines.length} ตู้
        </span>
      </div>

      {/* Physical Bay Floor Row */}
      <div className={`grid gap-3 ${gridClass}`}>
        {machines.map((machine) => {
          const isOperational =
            machine.status !== "OFFLINE" && machine.status !== "MAINTENANCE";
          const isAvailable = machine.status === "AVAILABLE";
          const isSelected = machine.id === selectedMachineId;
          const interactive = Boolean(onSelectMachine);
          const disabled = Boolean(
            interactive && (!isOperational || (selectableOnlyAvailable && !isAvailable))
          );
          const live = telemetryByMachine?.[machine.id];
          const motion = resolveBayMotion(machine, live);

          const cardClasses = `group relative flex flex-col items-center rounded-2xl border p-3 text-center transition-all ${
            isSelected
              ? isDryerZone
                ? "border-orange-400/70 bg-orange-500/12 ring-1 ring-orange-400/40 shadow-[0_0_24px_-8px_rgba(249,115,22,0.55)]"
                : "border-cyan-400/70 bg-cyan-500/12 ring-1 ring-cyan-400/40 shadow-[0_0_24px_-8px_rgba(34,211,238,0.55)]"
              : disabled
                ? "cursor-not-allowed border-white/[0.06] bg-white/[0.015] opacity-60"
                : interactive
                  ? "cursor-pointer border-white/10 bg-white/[0.03] hover:-translate-y-0.5 hover:border-white/25 hover:bg-white/[0.06]"
                  : "border-white/10 bg-white/[0.03]"
          }`;

          const bayInner = (
            <>
              {/* Cabinet Number Plate + Capacity */}
              <div className="mb-1.5 flex w-full items-center justify-between gap-1 text-[11px]">
                <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono font-bold text-white">
                  {machine.code}
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-300">
                  {machine.capacity_kg} kg
                </span>
              </div>

              {/* Compact SVG Front-Load Machine */}
              <div className="my-1 w-full">
                <WashingMachineVisual
                  size="compact"
                  machineType={machine.machine_type}
                  machineCode={machine.code}
                  status={machine.status}
                  drumRpm={motion.rpm}
                  waterTempC={motion.tempC}
                  powerWatts={motion.watts}
                />
              </div>

              {/* Status Badge */}
              <div className="mt-1.5">
                <StatusBadge status={machine.status} />
              </div>

              {/* Bottom Cabinet Spec Strip */}
              <div className="mt-2 flex w-full items-center justify-between border-t border-white/10 pt-2 text-[11px] tabular-nums">
                <span className="font-semibold text-white">
                  {formatThb(machine.pricing.base_price_thb)}
                </span>
                <span className="text-slate-400">{machine.cycle_count} รอบ</span>
              </div>
            </>
          );

          if (interactive) {
            return (
              <button
                key={machine.id}
                type="button"
                disabled={disabled}
                onClick={() => onSelectMachine?.(machine)}
                className={cardClasses}
              >
                {bayInner}
              </button>
            );
          }

          return (
            <div key={machine.id} className={cardClasses}>
              {bayInner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ShopFloorBayInner({
  machines,
  selectedMachineId,
  onSelectMachine,
  selectableOnlyAvailable = false,
  filterType = "ALL",
  telemetryByMachine,
  compactLayout = false,
}: ShopFloorBayProps) {
  const washers = machines.filter((m) => m.machine_type === "WASHER");
  const dryers = machines.filter((m) => m.machine_type === "DRYER");

  const showWashers = filterType === "ALL" || filterType === "WASHER";
  const showDryers = filterType === "ALL" || filterType === "DRYER";

  return (
    <div className={compactLayout ? "space-y-4" : "grid gap-5 xl:grid-cols-3"}>
      {showWashers ? (
        <div className={compactLayout ? "" : showDryers ? "xl:col-span-2" : "xl:col-span-3"}>
          <ZoneSection
            zoneTitle="โซนเครื่องซักผ้า"
            zoneSubtitle="รองรับน้ำเย็น / น้ำอุ่น / น้ำร้อน · เรียงตามขนาดถัง 10–18 kg"
            zoneType="WASHER"
            machines={washers}
            selectedMachineId={selectedMachineId}
            onSelectMachine={onSelectMachine}
            selectableOnlyAvailable={selectableOnlyAvailable}
            telemetryByMachine={telemetryByMachine}
            compactLayout={compactLayout}
          />
        </div>
      ) : null}

      {showDryers ? (
        <div className={compactLayout ? "" : showWashers ? "xl:col-span-1" : "xl:col-span-3"}>
          <ZoneSection
            zoneTitle="โซนเครื่องอบผ้า"
            zoneSubtitle="อบลมร้อนความเร็วสูง · ขนาดถัง 14–18 kg"
            zoneType="DRYER"
            machines={dryers}
            selectedMachineId={selectedMachineId}
            onSelectMachine={onSelectMachine}
            selectableOnlyAvailable={selectableOnlyAvailable}
            telemetryByMachine={telemetryByMachine}
            compactLayout={compactLayout}
          />
        </div>
      ) : null}
    </div>
  );
}

export const ShopFloorBay = memo(ShopFloorBayInner);
