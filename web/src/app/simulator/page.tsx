"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  emitTelemetry,
  listMachines,
  listRecentTelemetry,
  runAutoCycle,
} from "@/lib/api";
import { formatDateTime, formatDecimal, formatThb } from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  AutoCycleResponse,
  MachineOut,
  MachineStatus,
  TelemetryEventType,
  TelemetryRecordOut,
  WaterTemperature,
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

export default function IoTSimulatorPage() {
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryRecordOut[]>([]);
  const [machineId, setMachineId] = useState<string>("");
  const [autoTemp, setAutoTemp] = useState<WaterTemperature>("WARM");
  const [eventType, setEventType] = useState<TelemetryEventType>("HEARTBEAT");
  const [powerWatts, setPowerWatts] = useState<string>("1850.0000");
  const [waterTempC, setWaterTempC] = useState<string>("40.0000");
  const [drumRpm, setDrumRpm] = useState<string>("800");
  const [remainingSeconds, setRemainingSeconds] = useState<string>("1200");
  const [durationSeconds, setDurationSeconds] = useState<string>("300");
  const [targetStatus, setTargetStatus] = useState<"" | MachineStatus>("");

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [autoRunning, setAutoRunning] = useState<boolean>(false);
  const [lastAutoResult, setLastAutoResult] = useState<AutoCycleResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [machineData, telemetryData] = await Promise.all([
        listMachines(),
        listRecentTelemetry({ limit: 20 }),
      ]);
      setMachines(machineData);
      setTelemetry(telemetryData);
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

  const wsStatus = useLiveUpdates(() => {
    void loadData();
  });

  const selectedMachine = machines.find((m) => m.id === machineId) ?? null;

  async function handleAutoCycle() {
    if (!machineId) {
      return;
    }
    setAutoRunning(true);
    setError(null);
    setFeedback(null);
    setLastAutoResult(null);
    try {
      const res = await runAutoCycle({
        machine_id: machineId,
        water_temp: autoTemp,
        step_delay_ms: 1200,
      });
      setLastAutoResult(res);
      setFeedback(
        `จำลองรอบซักครบ ${res.steps_emitted} สเต็ปสำหรับ ${res.machine_code} (${res.water_temp}) สำเร็จ — ใช้ไฟ ${formatDecimal(res.total_kwh, 3)} kWh (${formatThb(res.total_electricity_cost_thb)} · ${res.tariff_applied})`
      );
      await loadData();
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Auto-cycle simulation failed";
      setError(msg);
    } finally {
      setAutoRunning(false);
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
      subtitle="จำลองรอบซัก/อบอัตโนมัติ (6 สเต็ป ~7 วินาที) หรือยิง Telemetry ทีละจุดเข้า MongoDB Time-Series (`machine_telemetry`)"
    >
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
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
          {/* 1-Click Demo Auto-Cycle Card */}
          <section className="rounded-2xl border border-sky-200 bg-sky-50/60 p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Demo 1 รอบซักเร็ว (Auto-Cycle Playback · ~7 วินาที)
                </h2>
                <p className="text-xs text-slate-600">
                  จำลองรอบ 30 นาทีเป็น 6 สเต็ป (`CYCLE_STARTED → HEARTBEAT → SPIN_PHASE → CYCLE_COMPLETED`), ยิงลง Time-Series, บวก `$inc cycle_count` และคำนวณค่าไฟจริงจาก `store_settings` (`FLAT`/`TOU`)
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  wsStatus === "connected"
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-slate-200 text-slate-600"
                }`}
              >
                {wsStatus === "connected" ? "WebSocket Live" : "WebSocket Offline"}
              </span>
            </div>

            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div className="min-w-56 flex-1">
                <label htmlFor="auto-machine" className="block text-xs font-semibold text-slate-700">
                  เลือกเครื่องที่จะจำลอง
                </label>
                <select
                  id="auto-machine"
                  value={machineId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setMachineId(nextId);
                    const found = machines.find((m) => m.id === nextId);
                    if (found && !found.supported_temps.includes(autoTemp)) {
                      const firstSupported = found.supported_temps[0];
                      if (firstSupported) {
                        setAutoTemp(firstSupported);
                      }
                    }
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {machines.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.code} — {m.label} ({m.status})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700">อุณหภูมิจำลอง</span>
                <div className="mt-1 flex gap-1.5">
                  {(["COLD", "WARM", "HOT"] as WaterTemperature[]).map((temp) => {
                    const supported = selectedMachine
                      ? selectedMachine.supported_temps.includes(temp)
                      : true;
                    return (
                      <button
                        key={temp}
                        type="button"
                        disabled={!supported || autoRunning}
                        onClick={() => setAutoTemp(temp)}
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                          autoTemp === temp
                            ? "border-sky-600 bg-sky-600 text-white"
                            : supported
                              ? "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                              : "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
                        }`}
                      >
                        {temp}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={autoRunning || !machineId}
                onClick={() => void handleAutoCycle()}
                className="rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {autoRunning ? "กำลังจำลองรอบซัก 6 สเต็ป..." : "เริ่มจำลอง 1 รอบครบวงจร"}
              </button>
            </div>

            {lastAutoResult ? (
              <div className="mt-4 grid gap-3 rounded-xl border border-sky-200 bg-white p-3 text-xs sm:grid-cols-4">
                <div>
                  <span className="text-slate-500">เครื่อง / อุณหภูมิ</span>
                  <p className="font-bold text-slate-900">
                    {lastAutoResult.machine_code} · {lastAutoResult.water_temp}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">พลังงานไฟรวม</span>
                  <p className="font-bold text-slate-900">
                    {formatDecimal(lastAutoResult.total_kwh, 4)} kWh
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">ค่าไฟจริง ({lastAutoResult.tariff_applied})</span>
                  <p className="font-bold text-emerald-700">
                    {formatThb(lastAutoResult.total_electricity_cost_thb)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">สถานะหลังจบ</span>
                  <p className="font-bold text-violet-700">{lastAutoResult.final_machine_status}</p>
                </div>
              </div>
            ) : null}
          </section>

          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
              {error}
            </div>
          ) : null}

          {feedback ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
              {feedback}
            </div>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-5">
            {/* Manual Telemetry Emitter Form */}
            <form
              onSubmit={(e) => void handleEmit(e)}
              className="lg:col-span-2 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div>
                <h2 className="text-base font-bold text-slate-900">Manual Single Telemetry Event</h2>
                <p className="text-xs text-slate-500">
                  ค่าไฟคำนวณอัตโนมัติจาก Power (W) × Duration (s) × Tariff ปัจจุบัน
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sim-event" className="block text-xs font-semibold text-slate-700">
                    Event Type
                  </label>
                  <select
                    id="sim-event"
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as TelemetryEventType)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {EVENT_TYPES.map((evt) => (
                      <option key={evt} value={evt}>
                        {evt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="sim-status" className="block text-xs font-semibold text-slate-700">
                    Update Status
                  </label>
                  <select
                    id="sim-status"
                    value={targetStatus}
                    onChange={(e) => setTargetStatus(e.target.value as "" | MachineStatus)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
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
                  <label htmlFor="sim-watts" className="block text-xs font-semibold text-slate-700">
                    Power (Watts)
                  </label>
                  <input
                    id="sim-watts"
                    type="text"
                    value={powerWatts}
                    onChange={(e) => setPowerWatts(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="sim-temp" className="block text-xs font-semibold text-slate-700">
                    Water Temp (°C)
                  </label>
                  <input
                    id="sim-temp"
                    type="text"
                    value={waterTempC}
                    onChange={(e) => setWaterTempC(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="sim-rpm" className="block text-xs font-semibold text-slate-700">
                    Drum RPM
                  </label>
                  <input
                    id="sim-rpm"
                    type="number"
                    min={0}
                    max={2000}
                    value={drumRpm}
                    onChange={(e) => setDrumRpm(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="sim-rem" className="block text-xs font-semibold text-slate-700">
                    Remaining (s)
                  </label>
                  <input
                    id="sim-rem"
                    type="number"
                    min={0}
                    max={10800}
                    value={remainingSeconds}
                    onChange={(e) => setRemainingSeconds(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="sim-dur" className="block text-xs font-semibold text-slate-700">
                    Duration Δt (s)
                  </label>
                  <input
                    id="sim-dur"
                    type="number"
                    min={1}
                    max={3600}
                    value={durationSeconds}
                    onChange={(e) => setDurationSeconds(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || autoRunning || !machineId}
                className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
              >
                {submitting ? "Sending POST /api/simulator/telemetry..." : "Emit Single Telemetry Event"}
              </button>
            </form>

            {/* Recent Time-Series Log */}
            <section className="lg:col-span-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Recent Time-Series Telemetry ({telemetry.length})
                  </h2>
                  <p className="text-xs text-slate-500">GET /api/simulator/telemetry</p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadData()}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Refresh
                </button>
              </div>

              {telemetry.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No telemetry events recorded yet"
                    description="Press 'เริ่มจำลอง 1 รอบครบวงจร' above or emit a single event to populate MongoDB Time-Series."
                  />
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 uppercase text-slate-500">
                        <th className="py-2 pr-3">Time</th>
                        <th className="py-2 pr-3">Machine</th>
                        <th className="py-2 pr-3">Event</th>
                        <th className="py-2 pr-3">Power / Temp</th>
                        <th className="py-2 pr-3">Energy Δ</th>
                        <th className="py-2">Cost Δ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {telemetry.map((rec, idx) => (
                        <tr key={`${rec.meta.machine_id}-${rec.timestamp}-${idx}`}>
                          <td className="py-2 pr-3 text-slate-500">
                            {formatDateTime(rec.timestamp)}
                          </td>
                          <td className="py-2 pr-3 font-semibold text-slate-900">
                            {rec.meta.machine_code}
                          </td>
                          <td className="py-2 pr-3">
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                              {rec.event_type}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-slate-700">
                            {formatDecimal(rec.power_watts, 0)} W ·{" "}
                            {formatDecimal(rec.water_temp_c, 0)} °C
                          </td>
                          <td className="py-2 pr-3 font-mono text-slate-700">
                            {formatDecimal(rec.energy_kwh_delta, 4)} kWh
                          </td>
                          <td className="py-2 font-medium text-slate-900">
                            {formatThb(rec.estimated_cost_delta_thb)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {machines.length > 0 ? (
                <div className="mt-5 border-t border-slate-100 pt-4">
                  <p className="mb-2 text-xs font-semibold text-slate-600">Current Machine States</p>
                  <div className="flex flex-wrap gap-2">
                    {machines.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1 text-xs"
                      >
                        <span className="font-semibold text-slate-900">{m.code}</span>
                        <StatusBadge status={m.status} />
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
