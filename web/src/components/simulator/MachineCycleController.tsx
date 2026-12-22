"use client";

import { CoinAcceptor } from "@/components/CoinAcceptor";
import { CycleCountdown } from "@/components/CycleCountdown";
import { formatClockTime, formatThb } from "@/lib/format";
import type {
  ActiveCycleInfo,
  CycleTimingMode,
  MachineOut,
  PaymentMethod,
  WaterTemperature,
  WeatherCondition,
} from "@/types/domain";

const TEMP_CHIP_ACTIVE: Record<WaterTemperature, string> = {
  COLD: "border-cyan-400/50 bg-cyan-500/20 text-cyan-100",
  WARM: "border-amber-400/50 bg-amber-500/20 text-amber-100",
  HOT: "border-rose-400/50 bg-rose-500/20 text-rose-100",
};

const REALTIME_DURATION_PRESETS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 1, label: "1 น. (เทส)" },
  { minutes: 15, label: "15 น." },
  { minutes: 30, label: "30 น." },
  { minutes: 45, label: "45 น." },
  { minutes: 60, label: "60 น." },
];

const WEATHER_OPTIONS: ReadonlyArray<{ value: WeatherCondition; label: string; activeClass: string }> = [
  {
    value: "SUNNY",
    label: "แดดออก (SUNNY)",
    activeClass: "border-amber-400/50 bg-amber-500/20 text-amber-100",
  },
  {
    value: "CLOUDY",
    label: "ครึ้ม (CLOUDY)",
    activeClass: "border-slate-300/40 bg-slate-400/20 text-slate-100",
  },
  {
    value: "RAINY",
    label: "ฝนตก (RAINY)",
    activeClass: "border-cyan-400/50 bg-cyan-500/20 text-cyan-100",
  },
];

export interface MachineCycleControllerProps {
  machines: MachineOut[];
  machineId: string;
  selectedMachine: MachineOut | null;
  activeByMachineId: Record<string, ActiveCycleInfo>;
  selectedActiveCycle: ActiveCycleInfo | null;
  selectedIsRunning: boolean;
  selectedNeedsUnload: boolean;
  selectedHasBooking: boolean;
  selectedRequiredThb: number;
  selectedInsertedThb: number;
  selectedIsPaid: boolean;
  autoTemp: WaterTemperature;
  timingMode: CycleTimingMode;
  durationMinutes: number;
  weatherCondition: WeatherCondition;
  paymentMethod: PaymentMethod;
  busyAction: string | null;
  onSelectMachine: (machine: MachineOut) => void;
  onChangeAutoTemp: (temp: WaterTemperature) => void;
  onChangeTimingMode: (mode: CycleTimingMode) => void;
  onChangeDurationMinutes: (minutes: number) => void;
  onChangeWeather: (weather: WeatherCondition) => void;
  onChangePaymentMethod: (method: PaymentMethod) => void;
  onInsertCoin: (amount: number) => void;
  onExactCoin: () => void;
  onRefundCoin: () => void;
  onUnloadSelected: (machine: MachineOut) => void;
  onStartSelected: () => void;
  onStopSelected: (machineId: string) => void;
}

export function MachineCycleController({
  machines,
  machineId,
  selectedMachine,
  activeByMachineId,
  selectedActiveCycle,
  selectedIsRunning,
  selectedNeedsUnload,
  selectedHasBooking,
  selectedRequiredThb,
  selectedInsertedThb,
  selectedIsPaid,
  autoTemp,
  timingMode,
  durationMinutes,
  weatherCondition,
  paymentMethod,
  busyAction,
  onSelectMachine,
  onChangeAutoTemp,
  onChangeTimingMode,
  onChangeDurationMinutes,
  onChangeWeather,
  onChangePaymentMethod,
  onInsertCoin,
  onExactCoin,
  onRefundCoin,
  onUnloadSelected,
  onStartSelected,
  onStopSelected,
}: MachineCycleControllerProps) {
  return (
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
            เลือกได้ทั้ง <strong>โหมดเดโม่เร็ว (~10 วิ)</strong> และ{" "}
            <strong>โหมดเวลาจริง (ตรงกับนาฬิกาจริง)</strong> — จบรอบแล้วบันทึกจำนวนรอบลง
            `machine_cycle_logs` ทันที
          </p>
        </div>

        {/* Dual Timing Mode Toggle */}
        <div className="space-y-2.5 rounded-xl border border-white/10 bg-white/[0.025] p-3">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#09090f]/70 p-1">
            <button
              type="button"
              onClick={() => onChangeTimingMode("DEMO")}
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
              onClick={() => onChangeTimingMode("REALTIME")}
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
                <span className="font-semibold text-emerald-200">ตั้งเวลาทำงานจริง (นาที):</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={120}
                    aria-label="Custom real-time duration minutes"
                    value={durationMinutes}
                    onChange={(e) => {
                      const parsed = Number.parseInt(e.target.value, 10);
                      onChangeDurationMinutes(Number.isFinite(parsed) ? parsed : 30);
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
                    onClick={() => onChangeDurationMinutes(preset.minutes)}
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
            <label htmlFor="auto-machine" className="block text-xs font-semibold text-slate-300">
              ตู้เป้าหมาย
            </label>
            <select
              id="auto-machine"
              value={machineId}
              onChange={(e) => {
                const found = machines.find((m) => m.id === e.target.value);
                if (found) {
                  onSelectMachine(found);
                }
              }}
              className="sf-input mt-1.5 w-full rounded-xl px-3 py-2.5 text-sm"
            >
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} — {m.label} ({activeByMachineId[m.id] ? "RUNNING" : m.status} ·{" "}
                  {m.cycle_count} รอบ)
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
                    onClick={() => onChangeAutoTemp(temp)}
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

        {/* Weather Tag */}
        <div>
          <span className="block text-xs font-semibold text-slate-300">
            บริบทสภาพอากาศตอนซัก (บันทึกลงประวัติพยากรณ์)
          </span>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {WEATHER_OPTIONS.map((w) => (
              <button
                key={w.value}
                type="button"
                onClick={() => onChangeWeather(w.value)}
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

        {/* Unload finished laundry OR CoinAcceptor */}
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
              onClick={() => onUnloadSelected(selectedMachine)}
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
            onChangePaymentMethod={onChangePaymentMethod}
            onInsertAmount={onInsertCoin}
            onExactInsert={onExactCoin}
            onRefund={onRefundCoin}
            disabled={busyAction !== null || !machineId}
          />
        ) : selectedHasBooking && !selectedIsRunning ? (
          <div className="rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3.5 py-2.5 text-xs text-cyan-100">
            ตู้นี้ผูกกับตั๋วจองลูกค้าแล้ว (ยอด {formatThb(selectedRequiredThb.toFixed(2))}) —
            สามารถกดเริ่มทำงานได้ทันที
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
            onClick={onStartSelected}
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
            onClick={() => onStopSelected(machineId)}
            className="rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-3 text-sm font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-35"
          >
            หยุดตู้ {selectedMachine?.code ?? ""}
          </button>
        </div>

        <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-400">
          <p className="font-semibold text-slate-200">ใช้งานได้ทั้ง 2 โหมดพร้อมกัน:</p>
          <p className="mt-1 leading-relaxed">
            สามารถสั่ง <strong className="text-emerald-300">W-10A โหมดเวลาจริง (1 หรือ 30 นาที)</strong>{" "}
            คู่กับ <strong className="text-violet-300">W-14A / D-18A โหมดเดโม่เร็ว (~10 วิ)</strong>{" "}
            ได้พร้อมกัน ทุกครั้งที่จบรอบจะบวก <code className="text-cyan-300">cycle_count</code>{" "}
            และลงบันทึกใน <code className="text-cyan-300">machine_cycle_logs</code> อัตโนมัติ
          </p>
        </div>
      </div>
    </div>
  );
}
