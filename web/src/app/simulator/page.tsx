"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { ShopFloorBay } from "@/components/ShopFloorBay";
import { WashingMachineVisual } from "@/components/WashingMachineVisual";
import { FleetControlBar } from "@/components/simulator/FleetControlBar";
import { MachineCycleController } from "@/components/simulator/MachineCycleController";
import { ManualTelemetryForm } from "@/components/simulator/ManualTelemetryForm";
import { RecentTelemetryTable } from "@/components/simulator/RecentTelemetryTable";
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
import { formatClockTime, formatDecimal, formatThb, parseDecimalDisplay } from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  ActiveCycleInfo,
  CycleStartItem,
  CycleTimingMode,
  LiveWeatherOut,
  MachineOut,
  MachineStatus,
  PaymentMethod,
  TelemetryEventType,
  TelemetryRecordOut,
  WaterTemperature,
  WeatherCondition,
} from "@/types/domain";

const RUSH_HOUR_TEMP_PALETTE: WaterTemperature[] = ["COLD", "WARM", "HOT", "COLD", "WARM", "HOT"];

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
  const [weatherSyncedOnce, setWeatherSyncedOnce] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("COIN");
  const [insertedByMachine, setInsertedByMachine] = useState<Record<string, number>>({});

  // Manual single-event telemetry form state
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

  const handleLiveWeatherLoaded = useCallback(
    (weather: LiveWeatherOut) => {
      if (!weatherSyncedOnce) {
        setWeatherCondition(weather.weather_condition);
        setWeatherSyncedOnce(true);
      }
    },
    [weatherSyncedOnce]
  );

  const handleSelectBayMachine = useCallback((m: MachineOut) => {
    setMachineId(m.id);
    setAutoTemp((prev) => (m.supported_temps.includes(prev) ? prev : (m.supported_temps[0] ?? prev)));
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
    setInsertedByMachine((prev) => ({ ...prev, [machineId]: selectedRequiredThb }));
  }, [machineId, selectedRequiredThb]);

  const handleRefundCoin = useCallback(() => {
    if (!machineId) {
      return;
    }
    setInsertedByMachine((prev) => ({ ...prev, [machineId]: 0 }));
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
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to unload machine");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStartSelectedMachine() {
    if (!machineId) {
      return;
    }
    if (!selectedIsPaid) {
      setError(`กรุณาหยอดเหรียญหรือสแกน QR ให้ครบ ${formatThb(selectedRequiredThb.toFixed(2))} ก่อนกดเริ่มทำงาน`);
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
        setFeedback(`เริ่มเครื่อง ${startedItem?.machine_code ?? ""} (${autoTemp}) · ${payDesc} · ${modeDesc}`);
      } else {
        setFeedback("เครื่องนี้กำลังรันอยู่แล้ว");
      }
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to start cycle");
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
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to start rush hour");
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
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to stop cycle");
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
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to stop all cycles");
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
      setFeedback(`เปิดประตูเอาผ้าออกครบทั้งหมด ${washCompletedMachines.length} ตู้ — สถานะกลับเป็นปกติ (AVAILABLE) แล้ว`);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to unload machines");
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
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to emit telemetry");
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
          <FleetControlBar
            wsStatus={wsStatus}
            machinesCount={machines.length}
            activeCycles={activeCycles}
            washCompletedMachines={washCompletedMachines}
            timingMode={timingMode}
            durationMinutes={durationMinutes}
            busyAction={busyAction}
            onWeatherLoaded={handleLiveWeatherLoaded}
            onStartRushHour={() => void handleStartRushHour()}
            onStopAll={() => void handleStopAll()}
            onResetCompletedAll={() => void handleResetCompletedMachines()}
            onFocusMachine={setMachineId}
            onStopMachine={(id) => void handleStopMachine(id)}
            onUnloadSingleMachine={(m) => void handleUnloadSingleMachine(m)}
          />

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

            <MachineCycleController
              machines={machines}
              machineId={machineId}
              selectedMachine={selectedMachine}
              activeByMachineId={activeByMachineId}
              selectedActiveCycle={selectedActiveCycle}
              selectedIsRunning={selectedIsRunning}
              selectedNeedsUnload={selectedNeedsUnload}
              selectedHasBooking={selectedHasBooking}
              selectedRequiredThb={selectedRequiredThb}
              selectedInsertedThb={selectedInsertedThb}
              selectedIsPaid={selectedIsPaid}
              autoTemp={autoTemp}
              timingMode={timingMode}
              durationMinutes={durationMinutes}
              weatherCondition={weatherCondition}
              paymentMethod={paymentMethod}
              busyAction={busyAction}
              onSelectMachine={handleSelectBayMachine}
              onChangeAutoTemp={setAutoTemp}
              onChangeTimingMode={setTimingMode}
              onChangeDurationMinutes={setDurationMinutes}
              onChangeWeather={setWeatherCondition}
              onChangePaymentMethod={setPaymentMethod}
              onInsertCoin={handleInsertCoin}
              onExactCoin={handleExactCoin}
              onRefundCoin={handleRefundCoin}
              onUnloadSelected={(m) => void handleUnloadSingleMachine(m)}
              onStartSelected={() => void handleStartSelectedMachine()}
              onStopSelected={(id) => void handleStopMachine(id)}
            />
          </section>

          <div className="grid gap-6 lg:grid-cols-5">
            <ManualTelemetryForm
              machineId={machineId}
              eventType={eventType}
              targetStatus={targetStatus}
              powerWatts={powerWatts}
              waterTempC={waterTempC}
              drumRpm={drumRpm}
              remainingSeconds={remainingSeconds}
              durationSeconds={durationSeconds}
              submitting={submitting}
              onChangeEventType={setEventType}
              onChangeTargetStatus={setTargetStatus}
              onChangePowerWatts={setPowerWatts}
              onChangeWaterTempC={setWaterTempC}
              onChangeDrumRpm={setDrumRpm}
              onChangeRemainingSeconds={setRemainingSeconds}
              onChangeDurationSeconds={setDurationSeconds}
              onSubmit={(e) => void handleEmit(e)}
            />
            <RecentTelemetryTable telemetry={telemetry} onRefresh={() => void loadData()} />
          </div>
        </div>
      )}
    </AppShell>
  );
}
