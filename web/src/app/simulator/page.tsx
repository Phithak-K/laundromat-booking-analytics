"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { CoinAcceptor } from "@/components/CoinAcceptor";
import { CycleCountdown } from "@/components/CycleCountdown";
import { EmptyState } from "@/components/EmptyState";
import { LiveClockBadge } from "@/components/LiveClockBadge";
import { ShopFloorBay } from "@/components/ShopFloorBay";
import { WashingMachineVisual } from "@/components/WashingMachineVisual";
import {
  ApiError,
  emitTelemetry,
  listActiveCycles,
  listMachines,
  listRecentTelemetry,
  startMultiCycles,
  stopMultiCycles,
  unloadMachine,
} from "@/lib/api";
import {
  formatClockTime,
  formatDateTime,
  formatDecimal,
  formatThb,
  parseDecimalDisplay,
} from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  ActiveCycleInfo,
  CycleStartItem,
  CycleTimingMode,
  MachineOut,
  MachineStatus,
  PaymentMethod,
  TelemetryEventType,
  TelemetryRecordOut,
  WaterTemperature,
  WeatherCondition,
} from "@/types/domain";

const EVENT_TYPES: TelemetryEventType[] = [
  "HEARTBEAT",
  "CYCLE_STARTED",
  "SPIN_PHASE",
  "CYCLE_COMPLETED",
  "DOOR_OPENED",
  "FAULT",
];

const TARGET_STATUSES: Array<"" | MachineStatus> = [
  "",
  "AVAILABLE",
  "RESERVED",
  "RUNNING",
  "WASH_COMPLETED",
  "OFFLINE",
  "MAINTENANCE",
];

const TEMP_CHIP_ACTIVE: Record<WaterTemperature, string> = {
  COLD: "border-cyan-400/50 bg-cyan-500/20 text-cyan-100",
  WARM: "border-amber-400/50 bg-amber-500/20 text-amber-100",
  HOT: "border-rose-400/50 bg-rose-500/20 text-rose-100",
};

const RUSH_HOUR_TEMP_PALETTE: WaterTemperature[] = ["COLD", "WARM", "HOT", "COLD", "WARM", "HOT"];

const REALTIME_DURATION_PRESETS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 1, label: "1 น. (เทส)" },
  { minutes: 15, label: "15 น." },
  { minutes: 30, label: "30 น." },
  { minutes: 45, label: "45 น." },
  { minutes: 60, label: "60 น." },
];

const WEATHER_OPTIONS: ReadonlyArray<{ value: WeatherCondition; label: string; activeClass: string }> = [
  { value: "SUNNY", label: "แดดออก (SUNNY)", activeClass: "border-amber-400/50 bg-amber-500/20 text-amber-100" },
  { value: "CLOUDY", label: "ครึ้ม (CLOUDY)", activeClass: "border-slate-300/40 bg-slate-400/20 text-slate-100" },
  { value: "RAINY", label: "ฝนตก (RAINY)", activeClass: "border-cyan-400/50 bg-cyan-500/20 text-cyan-100" },
];

function computeCyclePriceThb(machine: MachineOut | null, temp: WaterTemperature): number {
  if (!machine) {
    return 0;
  }
  const base = parseDecimalDisplay(machine.pricing.base_price_thb);
  const surcharge =
    temp === "HOT"
      ? parseDecimalDisplay(machine.pricing.hot_surcharge_thb)
      : temp === "WARM"
        ? parseDecimalDisplay(machine.pricing.warm_surcharge_thb)
        : 0;
  return Number((base + surcharge).toFixed(2));
}

export default function IoTSimulatorPage() {
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryRecordOut[]>([]);
  const [activeCycles, setActiveCycles] = useState<ActiveCycleInfo[]>([]);
  const [liveRecordByMachine, setLiveRecordByMachine] = useState<
    Record<string, TelemetryRecordOut>
  >({});

  const [machineId, setMachineId] = useState<string>("");
  const [autoTemp, setAutoTemp] = useState<WaterTemperature>("WARM");
  const [timingMode, setTimingMode] = useState<CycleTimingMode>("DEMO");
  const [durationMinutes, setDurationMinutes] = useState<number>(30);
  const [weatherCondition, setWeatherCondition] = useState<WeatherCondition>("SUNNY");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("COIN");
  const [insertedByMachine, setInsertedByMachine] = useState<Record<string, number>>({});
  const [eventType, setEventType] = useState<TelemetryEventType>("HEARTBEAT");
  const [powerWatts, setPowerWatts] = useState<string>("1850.0000");
  const [waterTempC, setWaterTempC] = useState<string>("40.0000");
  const [drumRpm, setDrumRpm] = useState<string>("800");
  const [remainingSeconds, setRemainingSeconds] = useState<string>("1200");
  const [durationSeconds, setDurationSeconds] = useState<string>("300");
  const [targetStatus, setTargetStatus] = useState<"" | MachineStatus>("");

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [machineData, telemetryData, activeData] = await Promise.all([
        listMachines(),
        listRecentTelemetry({ limit: 30 }),
        listActiveCycles(),
      ]);
      setMachines(machineData);
      setTelemetry(telemetryData);
      setActiveCycles(activeData);
      const firstMachine = machineData[0];
      if (firstMachine && !machineId) {
        setMachineId(firstMachine.id);
        const firstTemp = firstMachine.supported_temps[0];
        if (firstTemp) {
          setAutoTemp(firstTemp);
        }
      }
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to load simulator state";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [machineId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleLiveTelemetry = useCallback((record: TelemetryRecordOut) => {
    setLiveRecordByMachine((prev) => ({
      ...prev,
      [record.meta.machine_id]: record,
    }));
    setTelemetry((prev) => [record, ...prev.slice(0, 29)]);
  }, []);

  const wsStatus = useLiveUpdates(
    () => {
      void loadData();
    },
    ["change_stream"],
    handleLiveTelemetry
  );

  const selectedMachine = machines.find((m) => m.id === machineId) ?? null;

  const activeByMachineId = useMemo<Record<string, ActiveCycleInfo>>(() => {
    const map: Record<string, ActiveCycleInfo> = {};
    for (const cycle of activeCycles) {
      map[cycle.machine_id] = cycle;
    }
    return map;
  }, [activeCycles]);

  const telemetryByMachine = useMemo<Record<string, TelemetryRecordOut>>(() => {
    const map: Record<string, TelemetryRecordOut> = {};
    for (const rec of telemetry) {
      if (!map[rec.meta.machine_id]) {
        map[rec.meta.machine_id] = rec;
      }
    }
    for (const [mId, liveRec] of Object.entries(liveRecordByMachine)) {
      map[mId] = liveRec;
    }
    return map;
  }, [telemetry, liveRecordByMachine]);

  const handleSelectBayMachine = useCallback((m: MachineOut) => {
    setMachineId(m.id);
    setAutoTemp((prev) => {
      if (m.supported_temps.includes(prev)) {
        return prev;
      }
      return m.supported_temps[0] ?? prev;
    });
  }, []);

  const selectedActiveCycle = machineId ? activeByMachineId[machineId] ?? null : null;
  const selectedIsRunning = Boolean(selectedActiveCycle);
  const latestTelemetryForSelected = machineId ? telemetryByMachine[machineId] ?? null : null;

  const visualStatus: MachineStatus = selectedIsRunning
    ? "RUNNING"
    : selectedMachine?.status ?? "AVAILABLE";
  const visualRpm = latestTelemetryForSelected ? latestTelemetryForSelected.drum_rpm : 0;
  const visualTempC = latestTelemetryForSelected
    ? parseDecimalDisplay(latestTelemetryForSelected.water_temp_c)
    : 27;
  const visualWatts = latestTelemetryForSelected
    ? parseDecimalDisplay(latestTelemetryForSelected.power_watts)
    : 0;
  const visualStage = latestTelemetryForSelected
    ? latestTelemetryForSelected.event_type
    : visualStatus;

  const washCompletedMachines = machines.filter((m) => m.status === "WASH_COMPLETED");
  const selectedNeedsUnload = selectedMachine?.status === "WASH_COMPLETED" && !selectedIsRunning;
  const selectedRequiredThb = computeCyclePriceThb(selectedMachine, autoTemp);
  const selectedInsertedThb = machineId ? insertedByMachine[machineId] ?? 0 : 0;
  const selectedHasBooking = Boolean(selectedMachine?.current_booking_id);
  const selectedIsPaid = selectedHasBooking || selectedInsertedThb >= selectedRequiredThb;

  const handleInsertCoin = useCallback(
    (amount: number) => {
      if (!machineId) {
        return;
      }
      setInsertedByMachine((prev) => ({
        ...prev,
        [machineId]: Number(((prev[machineId] ?? 0) + amount).toFixed(2)),
      }));
    },
    [machineId]
  );

  const handleExactCoin = useCallback(() => {
    if (!machineId) {
      return;
    }
    setInsertedByMachine((prev) => ({
      ...prev,
      [machineId]: selectedRequiredThb,
    }));
  }, [machineId, selectedRequiredThb]);

  const handleRefundCoin = useCallback(() => {
    if (!machineId) {
      return;
    }
    setInsertedByMachine((prev) => ({
      ...prev,
      [machineId]: 0,
    }));
  }, [machineId]);

  async function handleUnloadSingleMachine(targetMachine: MachineOut) {
    setBusyAction(`unload-${targetMachine.id}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await unloadMachine(targetMachine.id);
      setFeedback(
        `เปิดประตูเอาผ้าออกจากตู้ ${res.machine.code} แล้ว — สถานะกลับเป็นปกติ (${res.machine.status}) พร้อมบันทึก DOOR_OPENED ลง Time-Series`
      );
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to unload machine";
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStartSelectedMachine() {
    if (!machineId) {
      return;
    }
    if (!selectedIsPaid) {
      setError(
        `กรุณาหยอดเหรียญหรือสแกน QR ให้ครบ ${formatThb(selectedRequiredThb.toFixed(2))} ก่อนกดเริ่มทำงาน`
      );
      return;
    }
    setBusyAction(`start-${machineId}`);
    setError(null);
    setFeedback(null);
    const safeMinutes = Math.min(120, Math.max(1, Math.round(durationMinutes || 30)));
    const amountToSend = selectedHasBooking ? selectedRequiredThb : selectedInsertedThb;
    try {
      const res = await startMultiCycles({
        cycles: [
          {
            machine_id: machineId,
            water_temp: autoTemp,
            mode: timingMode,
            duration_minutes: safeMinutes,
            step_delay_ms: 1700,
            stagger_delay_ms: 0,
            realtime_tick_seconds: safeMinutes <= 2 ? 5 : 15,
            weather_condition: weatherCondition,
            payment_method: selectedHasBooking ? "BOOKING_PREPAID" : paymentMethod,
            payment_inserted_thb: amountToSend.toFixed(2),
          },
        ],
      });
      if (res.started.length > 0) {
        const startedItem = res.started[0];
        setInsertedByMachine((prev) => ({ ...prev, [machineId]: 0 }));
        const modeDesc =
          timingMode === "REALTIME"
            ? `โหมดเวลาจริง ${safeMinutes} นาที (เสร็จเวลา ${formatClockTime(startedItem?.estimated_finish_at)})`
            : "โหมดเดโม่เร็ว (~10 วิ)";
        const changeAmt = startedItem ? parseDecimalDisplay(startedItem.change_returned_thb) : 0;
        const payDesc =
          changeAmt > 0
            ? `รับเงิน ${formatThb(startedItem?.amount_inserted_thb ?? "0.00")} · ทอน ${formatThb(startedItem?.change_returned_thb ?? "0.00")}`
            : `ชำระครบ ${formatThb(startedItem?.required_amount_thb ?? "0.00")} (${startedItem?.payment_method ?? paymentMethod})`;
        setFeedback(
          `เริ่มเครื่อง ${startedItem?.machine_code ?? ""} (${autoTemp}) · ${payDesc} · ${modeDesc}`
        );
      } else {
        setFeedback("เครื่องนี้กำลังรันอยู่แล้ว");
      }
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to start cycle";
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStartRushHour() {
    const idleMachines = machines.filter(
      (m) => !activeByMachineId[m.id] && m.status !== "WASH_COMPLETED"
    );
    if (idleMachines.length === 0) {
      setFeedback(
        washCompletedMachines.length > 0
          ? "กรุณากดเปิดประตูเอาผ้าออกจากตู้ที่ซักเสร็จก่อน แล้วค่อยกดจำลองร้านคึกคักครับ"
          : "ทุกตู้กำลังรันอยู่พร้อมกันแล้ว!"
      );
      return;
    }
    setBusyAction("rush-hour");
    setError(null);
    setFeedback(null);
    const safeMinutes = Math.min(120, Math.max(1, Math.round(durationMinutes || 30)));
    try {
      const cycles: CycleStartItem[] = idleMachines.map((m, idx) => {
        const preferred = RUSH_HOUR_TEMP_PALETTE[idx % RUSH_HOUR_TEMP_PALETTE.length] ?? "WARM";
        const chosenTemp = m.supported_temps.includes(preferred)
          ? preferred
          : (m.supported_temps[0] ?? "WARM");
        const exactPrice = computeCyclePriceThb(m, chosenTemp);
        return {
          machine_id: m.id,
          water_temp: chosenTemp,
          mode: timingMode,
          duration_minutes: safeMinutes,
          step_delay_ms: 1800,
          stagger_delay_ms: timingMode === "REALTIME" ? idx * 250 : idx * 550,
          realtime_tick_seconds: safeMinutes <= 2 ? 5 : 15,
          weather_condition: weatherCondition,
          payment_method: "COIN",
          payment_inserted_thb: exactPrice.toFixed(2),
        };
      });

      const res = await startMultiCycles({ cycles });
      setFeedback(
        `โหมดชั่วโมงเร่งด่วน (${timingMode === "REALTIME" ? `เวลาจริง ${safeMinutes} นาที` : "เดโม่เร็ว"}): หยอดครบอัตโนมัติและสั่งรันพร้อมกัน ${res.started.length} ตู้ (${res.started
          .map((s) => `${s.machine_code}:${formatThb(s.required_amount_thb)}`)
          .join(", ")})`
      );
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to start rush hour simulation";
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStopMachine(targetMachineId: string) {
    setBusyAction(`stop-${targetMachineId}`);
    setError(null);
    setFeedback(null);
    try {
      await stopMultiCycles({ machine_ids: [targetMachineId] });
      setFeedback("หยุดการจำลองเครื่องที่เลือกเรียบร้อย");
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to stop cycle";
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStopAll() {
    setBusyAction("stop-all");
    setError(null);
    setFeedback(null);
    try {
      const res = await stopMultiCycles({ stop_all: true });
      setFeedback(`หยุดเครื่องที่กำลังจำลองทั้งหมด ${res.stopped_machine_ids.length} ตู้แล้ว`);
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to stop all cycles";
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleResetCompletedMachines() {
    if (washCompletedMachines.length === 0) {
      return;
    }
    setBusyAction("reset-completed");
    setError(null);
    setFeedback(null);
    try {
      await Promise.all(washCompletedMachines.map((m) => unloadMachine(m.id)));
      setFeedback(
        `เปิดประตูเอาผ้าออกครบทั้งหมด ${washCompletedMachines.length} ตู้ — สถานะกลับเป็นปกติ (AVAILABLE) แล้ว`
      );
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to unload completed machines";
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleEmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!machineId) {
      return;
    }
    setSubmitting(true);
    setError(null);
    setFeedback(null);
    try {
      const emitted = await emitTelemetry({
        machine_id: machineId,
        event_type: eventType,
        power_watts: powerWatts,
        water_temp_c: waterTempC,
        drum_rpm: Number.parseInt(drumRpm, 10) || 0,
        remaining_seconds: Number.parseInt(remainingSeconds, 10) || 0,
        duration_seconds: Number.parseInt(durationSeconds, 10) || 60,
        target_machine_status: targetStatus === "" ? null : targetStatus,
      });
      handleLiveTelemetry(emitted);
      setFeedback(
        `บันทึก Time-Series telemetry สำหรับ ${emitted.meta.machine_code} (${emitted.event_type}) — ${formatDecimal(emitted.energy_kwh_delta, 4)} kWh (${formatThb(emitted.estimated_cost_delta_thb)})`
      );
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to emit telemetry";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppShell
      title="Virtual IoT Machine Simulator"
      subtitle="คุมและจำลองการทำงานพร้อมกันได้หลายตู้แบบอิสระเหมือนร้านจริง — ส่ง Telemetry สดเข้า WebSocket + MongoDB Time-Series"
    >
      {loading ? (
        <div className="sf-glass rounded-2xl p-8 text-center text-sm text-slate-400">
          Loading machines and recent Time-Series telemetry...
        </div>
      ) : error && machines.length === 0 ? (
        <EmptyState
          tone="error"
          title="Simulator API Unreachable"
          description={error}
          onRetry={() => void loadData()}
        />
      ) : (
        <div className="space-y-6">
          {/* Fleet Multi-Machine Control Bar */}
          <section className="sf-glass-elevated flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <LiveClockBadge />
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${
                  wsStatus === "connected"
                    ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/30"
                    : "bg-white/[0.05] text-slate-400 ring-white/10"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    wsStatus === "connected" ? "bg-emerald-400 sf-led-blinking" : "bg-slate-500"
                  }`}
                />
                {wsStatus === "connected" ? "WebSocket Live" : "WS Offline"}
              </span>

              <span className="text-xs font-semibold tabular-nums text-slate-200">
                กำลังทำงาน{" "}
                <strong className="text-cyan-300">{activeCycles.length}</strong> /{" "}
                {machines.length} ตู้
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyAction !== null || activeCycles.length >= machines.length}
                onClick={() => void handleStartRushHour()}
                className="rounded-xl bg-gradient-to-r from-cyan-500 via-sky-500 to-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-45"
              >
                {busyAction === "rush-hour"
                  ? "กำลังสตาร์ททุกตู้..."
                  : timingMode === "REALTIME"
                    ? `จำลองร้านคึกคัก (เวลาจริง ${durationMinutes} น.)`
                    : "จำลองร้านคึกคัก (โหมดเดโม่เร็ว)"}
              </button>

              {activeCycles.length > 0 ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleStopAll()}
                  className="rounded-xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-45"
                >
                  หยุดทุกตู้ ({activeCycles.length})
                </button>
              ) : null}

              {washCompletedMachines.length > 0 ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleResetCompletedMachines()}
                  className="rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-45"
                >
                  เปิดประตูเอาผ้าออกทุกตู้ → AVAILABLE ({washCompletedMachines.length})
                </button>
              ) : null}
            </div>
          </section>

          {/* Per-machine Ready-to-Unload Strip (`WASH_COMPLETED` -> `AVAILABLE`) */}
          {washCompletedMachines.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3.5 py-2.5 text-xs">
              <span className="font-semibold text-violet-200">
                ตู้ที่ซัก/อบเสร็จแล้ว (กดเปิดประตูเอาผ้าออกเพื่อคืนสถานะปกติ):
              </span>
              {washCompletedMachines.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleUnloadSingleMachine(m)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-100 transition hover:bg-emerald-500/25 disabled:opacity-45"
                >
                  <span className="font-mono">{m.code}</span>
                  <span>เอาผ้าออก → ว่าง</span>
                </button>
              ))}
            </div>
          ) : null}

          {/* Active Running Cycles Strip (per-machine live wall-clock countdown & quick stop) */}
          {activeCycles.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {activeCycles.map((cycle) => (
                <div
                  key={cycle.machine_id}
                  className="inline-flex flex-wrap items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3 py-1.5 text-xs tabular-nums"
                >
                  <button
                    type="button"
                    onClick={() => setMachineId(cycle.machine_id)}
                    className="flex items-center gap-1.5 font-semibold text-cyan-100 hover:underline"
                  >
                    <span className="h-2 w-2 rounded-full bg-cyan-400 sf-led-blinking" />
                    <span className="font-mono">{cycle.machine_code}</span>
                    <span className="text-[11px] text-cyan-200/80">{cycle.water_temp}</span>
                  </button>
                  <CycleCountdown
                    estimatedFinishAt={cycle.estimated_finish_at}
                    durationSecondsTotal={cycle.duration_seconds_total}
                    mode={cycle.mode}
                  />
                  <button
                    type="button"
                    onClick={() => void handleStopMachine(cycle.machine_id)}
                    className="rounded px-1.5 py-0.5 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20"
                  >
                    หยุด
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
              {error}
            </div>
          ) : null}

          {feedback ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-3 text-xs font-medium text-emerald-200">
              {feedback}
            </div>
          ) : null}

          {/* Interactive 6-Bay Shop Floor (all running bays spin simultaneously!) */}
          {machines.length > 0 ? (
            <section className="space-y-3">
              <div>
                <h2 className="text-sm font-bold text-white">
                  1. แผนผังตู้ในร้าน (คลิกเลือกตู้แล้วสั่งรันต่อกันได้หลายตู้พร้อมกัน)
                </h2>
                <p className="text-xs text-slate-400">
                  แต่ละตู้ทำงานแยกอิสระ — ดูถังหมุน ความเร็ว RPM และสีน้ำ/ความร้อนเปลี่ยนสดพร้อมกันทุกตู้
                </p>
              </div>
              <ShopFloorBay
                machines={machines}
                selectedMachineId={machineId}
                telemetryByMachine={telemetryByMachine}
                onSelectMachine={handleSelectBayMachine}
              />
            </section>
          ) : null}

          {/* Hero Centerpiece: Selected Machine SVG + Per-Machine Start/Stop Controller */}
          <section className="grid items-stretch gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <WashingMachineVisual
                machineType={selectedMachine?.machine_type ?? "WASHER"}
                machineCode={selectedMachine?.code}
                status={visualStatus}
                drumRpm={visualRpm}
                waterTempC={visualTempC}
                powerWatts={visualWatts}
                cycleStage={visualStage}
              />
            </div>

            <div className="sf-glass-elevated relative flex flex-col justify-between overflow-hidden rounded-2xl p-5 lg:col-span-7">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-cyan-400/60 via-indigo-400/50 to-violet-400/50"
              />

              <div className="space-y-4">
                <div>
                  <h2 className="text-base font-bold text-white">
                    2. ควบคุมตู้ที่เลือก:{" "}
                    <span className="font-mono text-cyan-300">
                      {selectedMachine ? `${selectedMachine.code} (${selectedMachine.label})` : "—"}
                    </span>
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    เลือกได้ทั้ง <strong>โหมดเดโม่เร็ว (~10 วิ)</strong> และ <strong>โหมดเวลาจริง (ตรงกับนาฬิกาจริง)</strong> — จบรอบแล้วบันทึกจำนวนรอบลง `machine_cycle_logs` ทันที
                  </p>
                </div>

                {/* Dual Timing Mode Toggle: DEMO vs REALTIME */}
                <div className="space-y-2.5 rounded-xl border border-white/10 bg-white/[0.025] p-3">
                  <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#09090f]/70 p-1">
                    <button
                      type="button"
                      onClick={() => setTimingMode("DEMO")}
                      className={`rounded-lg py-2 text-xs font-semibold transition ${
                        timingMode === "DEMO"
                          ? "bg-violet-500/25 text-violet-100 ring-1 ring-inset ring-violet-400/40"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      โหมดเดโม่เร็ว (~10 วินาที)
                    </button>
                    <button
                      type="button"
                      onClick={() => setTimingMode("REALTIME")}
                      className={`rounded-lg py-2 text-xs font-semibold transition ${
                        timingMode === "REALTIME"
                          ? "bg-emerald-500/25 text-emerald-100 ring-1 ring-inset ring-emerald-400/40"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      โหมดเวลาจริง (ตามนาฬิกา)
                    </button>
                  </div>

                  {timingMode === "REALTIME" ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-emerald-200">
                          ตั้งเวลาทำงานจริง (นาที):
                        </span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={1}
                            max={120}
                            aria-label="Custom real-time duration minutes"
                            value={durationMinutes}
                            onChange={(e) => {
                              const parsed = Number.parseInt(e.target.value, 10);
                              setDurationMinutes(Number.isFinite(parsed) ? parsed : 30);
                            }}
                            className="sf-input w-20 rounded-lg px-2 py-1 font-mono text-xs tabular-nums"
                          />
                          <span className="text-slate-400">นาที</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {REALTIME_DURATION_PRESETS.map((preset) => (
                          <button
                            key={preset.minutes}
                            type="button"
                            onClick={() => setDurationMinutes(preset.minutes)}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold tabular-nums transition ${
                              durationMinutes === preset.minutes
                                ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-100"
                                : "border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25"
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      ย่อรอบซัก/อบ 30 นาทีให้จบใน ~10 วินาที (6 สเต็ป) เหมาะสำหรับสาธิตสดและทดสอบหลายตู้พร้อมกัน
                    </p>
                  )}
                </div>

                {selectedActiveCycle ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/35 bg-cyan-500/12 px-3.5 py-2.5 text-xs">
                    <div className="text-cyan-100">
                      <span className="font-semibold">กำลังนับเวลาจริง:</span> เริ่ม{" "}
                      <span className="font-mono">{formatClockTime(selectedActiveCycle.started_at)}</span>
                    </div>
                    <CycleCountdown
                      estimatedFinishAt={selectedActiveCycle.estimated_finish_at}
                      durationSecondsTotal={selectedActiveCycle.duration_seconds_total}
                      mode={selectedActiveCycle.mode}
                    />
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="auto-machine"
                      className="block text-xs font-semibold text-slate-300"
                    >
                      ตู้เป้าหมาย
                    </label>
                    <select
                      id="auto-machine"
                      value={machineId}
                      onChange={(e) => {
                        const found = machines.find((m) => m.id === e.target.value);
                        if (found) {
                          handleSelectBayMachine(found);
                        }
                      }}
                      className="sf-input mt-1.5 w-full rounded-xl px-3 py-2.5 text-sm"
                    >
                      {machines.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.code} — {m.label} ({activeByMachineId[m.id] ? "RUNNING" : m.status} · {m.cycle_count} รอบ)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <span className="block text-xs font-semibold text-slate-300">
                      อุณหภูมิน้ำ / ความร้อน
                    </span>
                    <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                      {(["COLD", "WARM", "HOT"] as WaterTemperature[]).map((temp) => {
                        const supported = selectedMachine
                          ? selectedMachine.supported_temps.includes(temp)
                          : true;
                        return (
                          <button
                            key={temp}
                            type="button"
                            disabled={!supported}
                            onClick={() => setAutoTemp(temp)}
                            className={`rounded-xl border py-2.5 text-xs font-semibold transition ${
                              autoTemp === temp
                                ? TEMP_CHIP_ACTIVE[temp]
                                : supported
                                  ? "border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25 hover:bg-white/[0.07]"
                                  : "cursor-not-allowed border-white/[0.05] bg-white/[0.015] text-slate-600"
                            }`}
                          >
                            {temp}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Weather Tag for Forecast Ledger */}
                <div>
                  <span className="block text-xs font-semibold text-slate-300">
                    บริบทสภาพอากาศตอนซัก (บันทึกลงประวัติพยากรณ์)
                  </span>
                  <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                    {WEATHER_OPTIONS.map((w) => (
                      <button
                        key={w.value}
                        type="button"
                        onClick={() => setWeatherCondition(w.value)}
                        className={`rounded-xl border px-2 py-2 text-[11px] font-semibold transition ${
                          weatherCondition === w.value
                            ? w.activeClass
                            : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/25 hover:text-slate-200"
                        }`}
                      >
                        {w.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Step-sensitive Cabinet Action: Unload finished laundry OR Insert Coins */}
                {selectedNeedsUnload && selectedMachine ? (
                  <div className="space-y-2.5 rounded-xl border border-emerald-400/40 bg-emerald-500/12 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-bold text-emerald-200">
                        ตู้ {selectedMachine.code} ซัก/อบเสร็จเรียบร้อยแล้ว!
                      </p>
                      <span className="rounded-full bg-violet-500/20 px-2 py-0.5 text-[10px] font-bold text-violet-200">
                        WASH_COMPLETED
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">
                      กดปุ่มด้านล่างเพื่อจำลองการเปิดประตูเอาผ้าออกจากถัง — ระบบจะยิงเซนเซอร์{" "}
                      <code className="text-emerald-200">DOOR_OPENED</code> และเปลี่ยนสถานะกลับเป็น{" "}
                      <strong className="text-emerald-200">AVAILABLE (ปกติ)</strong> ทันที
                    </p>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleUnloadSingleMachine(selectedMachine)}
                      className="w-full rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-3 text-sm font-bold text-white transition hover:from-emerald-400 hover:to-teal-400 disabled:opacity-45"
                    >
                      เปิดประตูเอาผ้าออก · คืนสถานะ {selectedMachine.code} เป็น AVAILABLE
                    </button>
                  </div>
                ) : !selectedIsRunning && !selectedHasBooking ? (
                  <CoinAcceptor
                    requiredThb={selectedRequiredThb}
                    insertedThb={selectedInsertedThb}
                    paymentMethod={paymentMethod}
                    onChangePaymentMethod={setPaymentMethod}
                    onInsertAmount={handleInsertCoin}
                    onExactInsert={handleExactCoin}
                    onRefund={handleRefundCoin}
                    disabled={busyAction !== null || !machineId}
                  />
                ) : selectedHasBooking && !selectedIsRunning ? (
                  <div className="rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3.5 py-2.5 text-xs text-cyan-100">
                    ตู้นี้ผูกกับตั๋วจองลูกค้าแล้ว (ยอด {formatThb(selectedRequiredThb.toFixed(2))}) — สามารถกดเริ่มทำงานได้ทันที
                  </div>
                ) : null}

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={
                      selectedIsRunning ||
                      selectedNeedsUnload ||
                      !selectedIsPaid ||
                      busyAction !== null ||
                      !machineId
                    }
                    onClick={() => void handleStartSelectedMachine()}
                    className="rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 px-4 py-3 text-sm font-semibold text-white transition hover:from-cyan-400 hover:to-indigo-400 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {selectedIsRunning
                      ? `ตู้ ${selectedMachine?.code ?? ""} กำลังทำงาน...`
                      : selectedNeedsUnload
                        ? `เอาผ้าออกจาก ${selectedMachine?.code ?? ""} ก่อน`
                        : !selectedIsPaid
                          ? `หยอดอีก ${formatThb((selectedRequiredThb - selectedInsertedThb).toFixed(2))} เพื่อเริ่ม`
                          : timingMode === "REALTIME"
                            ? `เริ่มเวลาจริง ${durationMinutes} น. · ${selectedMachine?.code ?? ""} ✓`
                            : `เริ่มเดโม่เร็ว · ${selectedMachine?.code ?? ""} (${autoTemp}) ✓`}
                  </button>

                  <button
                    type="button"
                    disabled={!selectedIsRunning || busyAction !== null}
                    onClick={() => void handleStopMachine(machineId)}
                    className="rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-3 text-sm font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    หยุดตู้ {selectedMachine?.code ?? ""}
                  </button>
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-400">
                  <p className="font-semibold text-slate-200">ใช้งานได้ทั้ง 2 โหมดพร้อมกัน:</p>
                  <p className="mt-1 leading-relaxed">
                    สามารถสั่ง <strong className="text-emerald-300">W-10A โหมดเวลาจริง (1 หรือ 30 นาที)</strong> คู่กับ{" "}
                    <strong className="text-violet-300">W-14A / D-18A โหมดเดโม่เร็ว (~10 วิ)</strong> ได้พร้อมกัน ทุกครั้งที่จบรอบจะบวก <code className="text-cyan-300">cycle_count</code> และลงบันทึกใน <code className="text-cyan-300">machine_cycle_logs</code> อัตโนมัติ
                  </p>
                </div>
              </div>
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-5">
            {/* Manual Telemetry Emitter Form */}
            <form
              onSubmit={(e) => void handleEmit(e)}
              className="sf-glass lg:col-span-2 space-y-4 rounded-2xl p-5"
            >
              <div>
                <h2 className="text-base font-bold text-white">Manual Single Telemetry Event</h2>
                <p className="text-xs text-slate-400">
                  ทดลองปรับ RPM ≥ 800 (สั่น + Speed Blur) หรือ Temp ≥ 50°C (สีส้มแดง + ไอน้ำ) แล้วยิงเข้า Time-Series
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sim-event" className="block text-xs font-semibold text-slate-300">
                    Event Type
                  </label>
                  <select
                    id="sim-event"
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as TelemetryEventType)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-sm"
                  >
                    {EVENT_TYPES.map((evt) => (
                      <option key={evt} value={evt}>
                        {evt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="sim-status"
                    className="block text-xs font-semibold text-slate-300"
                  >
                    Update Status
                  </label>
                  <select
                    id="sim-status"
                    value={targetStatus}
                    onChange={(e) => setTargetStatus(e.target.value as "" | MachineStatus)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 text-sm"
                  >
                    {TARGET_STATUSES.map((st) => (
                      <option key={st || "unchanged"} value={st}>
                        {st === "" ? "(Keep unchanged)" : st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sim-watts" className="block text-xs font-semibold text-slate-300">
                    Power (Watts)
                  </label>
                  <input
                    id="sim-watts"
                    type="text"
                    value={powerWatts}
                    onChange={(e) => setPowerWatts(e.target.value)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="sim-temp" className="block text-xs font-semibold text-slate-300">
                    Water Temp (°C)
                  </label>
                  <input
                    id="sim-temp"
                    type="text"
                    value={waterTempC}
                    onChange={(e) => setWaterTempC(e.target.value)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="sim-rpm" className="block text-xs font-semibold text-slate-300">
                    Drum RPM
                  </label>
                  <input
                    id="sim-rpm"
                    type="number"
                    min={0}
                    max={2000}
                    value={drumRpm}
                    onChange={(e) => setDrumRpm(e.target.value)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="sim-rem" className="block text-xs font-semibold text-slate-300">
                    Remaining (s)
                  </label>
                  <input
                    id="sim-rem"
                    type="number"
                    min={0}
                    max={10800}
                    value={remainingSeconds}
                    onChange={(e) => setRemainingSeconds(e.target.value)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="sim-dur" className="block text-xs font-semibold text-slate-300">
                    Duration Δt (s)
                  </label>
                  <input
                    id="sim-dur"
                    type="number"
                    min={1}
                    max={3600}
                    value={durationSeconds}
                    onChange={(e) => setDurationSeconds(e.target.value)}
                    className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !machineId}
                className="w-full rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:border-white/30 hover:bg-white/15 disabled:opacity-50"
              >
                {submitting ? "Sending POST /api/simulator/telemetry..." : "Emit Single Telemetry Event"}
              </button>
            </form>

            {/* Recent Time-Series Log */}
            <section className="sf-glass lg:col-span-3 rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-white">
                    Recent Time-Series Telemetry{" "}
                    <span className="tabular-nums text-slate-400">({telemetry.length})</span>
                  </h2>
                  <p className="text-xs text-slate-400">GET /api/simulator/telemetry</p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadData()}
                  className="rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/[0.09]"
                >
                  Refresh
                </button>
              </div>

              {telemetry.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No telemetry events recorded yet"
                    description="Press 'จำลองร้านคึกคัก' or start individual machines above to stream live Time-Series telemetry."
                  />
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="py-2 pr-3">Time</th>
                        <th className="py-2 pr-3">Machine</th>
                        <th className="py-2 pr-3">Event</th>
                        <th className="py-2 pr-3">RPM / Temp / W</th>
                        <th className="py-2 pr-3">Energy Δ</th>
                        <th className="py-2">Cost Δ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {telemetry.map((rec, idx) => (
                        <tr
                          key={`${rec.meta.machine_id}-${rec.timestamp}-${idx}`}
                          className="transition hover:bg-white/[0.025]"
                        >
                          <td className="py-2.5 pr-3 text-slate-400">
                            {formatDateTime(rec.timestamp)}
                          </td>
                          <td className="py-2.5 pr-3 font-mono font-semibold text-cyan-200">
                            {rec.meta.machine_code}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className="rounded-md border border-white/10 bg-white/[0.05] px-2 py-0.5 font-medium text-slate-200">
                              {rec.event_type}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-slate-300">
                            {rec.drum_rpm}r · {formatDecimal(rec.water_temp_c, 0)}°C ·{" "}
                            {formatDecimal(rec.power_watts, 0)}W
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-cyan-300">
                            {formatDecimal(rec.energy_kwh_delta, 4)} kWh
                          </td>
                          <td className="py-2.5 font-semibold text-emerald-300">
                            {formatThb(rec.estimated_cost_delta_thb)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
