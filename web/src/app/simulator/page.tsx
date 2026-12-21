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
} from "@/lib/api";
import { formatDateTime, formatDecimal, formatThb } from "@/lib/format";
import type {
  MachineOut,
  MachineStatus,
  TelemetryEventType,
  TelemetryRecordOut,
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
  const [eventType, setEventType] = useState<TelemetryEventType>("HEARTBEAT");
  const [powerWatts, setPowerWatts] = useState<string>("1850.0000");
  const [waterTempC, setWaterTempC] = useState<string>("40.0000");
  const [drumRpm, setDrumRpm] = useState<string>("800");
  const [remainingSeconds, setRemainingSeconds] = useState<string>("1200");
  const [costDeltaThb, setCostDeltaThb] = useState<string>("0.75");
  const [targetStatus, setTargetStatus] = useState<"" | MachineStatus>("");

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [machineData, telemetryData] = await Promise.all([
        listMachines(),
        listRecentTelemetry({ limit: 15 }),
      ]);
      setMachines(machineData);
      setTelemetry(telemetryData);
      const firstMachine = machineData[0];
      if (firstMachine && !machineId) {
        setMachineId(firstMachine.id);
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
        estimated_cost_delta_thb: costDeltaThb,
        target_machine_status: targetStatus === "" ? null : targetStatus,
      });
      setFeedback(
        `บันทึก Time-Series telemetry สำหรับ ${emitted.meta.machine_code} (${emitted.event_type}) สำเร็จ`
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
      subtitle="ส่ง Telemetry จำลองเข้า MongoDB Time-Series (`machine_telemetry`) แทนฮาร์ดแวร์จริง"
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
        <div className="grid gap-6 lg:grid-cols-5">
          {/* Telemetry Emitter Form */}
          <form
            onSubmit={(e) => void handleEmit(e)}
            className="lg:col-span-2 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <h2 className="text-base font-bold text-slate-900">Emit Telemetry Event</h2>

            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {error}
              </div>
            ) : null}

            {feedback ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                {feedback}
              </div>
            ) : null}

            <div>
              <label htmlFor="sim-machine" className="block text-xs font-semibold text-slate-700">
                Target Machine
              </label>
              <select
                id="sim-machine"
                value={machineId}
                onChange={(e) => setMachineId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {machines.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} — {m.label} ({m.status})
                  </option>
                ))}
              </select>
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
                  Update Status (Optional)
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
                <label htmlFor="sim-cost" className="block text-xs font-semibold text-slate-700">
                  Cost Delta (THB)
                </label>
                <input
                  id="sim-cost"
                  type="text"
                  value={costDeltaThb}
                  onChange={(e) => setCostDeltaThb(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || !machineId}
              className="w-full rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {submitting ? "Sending POST /api/simulator/telemetry..." : "Emit Telemetry Event"}
            </button>

            <p className="text-[11px] text-slate-500">
              TODO: เพิ่มปุ่ม Auto-Cycle Playback จำลองรอบซักครบวงจรและส่งสถานะผ่าน Change Streams
            </p>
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
                  description="Use the form on the left to emit your first simulated IoT record into MongoDB Time-Series."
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
                      <th className="py-2 pr-3">RPM / Rem</th>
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
                          {formatDecimal(rec.power_watts, 1)} W ·{" "}
                          {formatDecimal(rec.water_temp_c, 1)} °C
                        </td>
                        <td className="py-2 pr-3 text-slate-700">
                          {rec.drum_rpm} rpm · {rec.remaining_seconds}s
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

            {/* Quick fleet reference */}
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
      )}
    </AppShell>
  );
}
