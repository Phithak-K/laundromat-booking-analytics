"use client";

import type { FormEvent } from "react";

import type { ElectricityRateMode } from "@/types/domain";

export interface TariffSettingsFormProps {
  rateMode: ElectricityRateMode;
  flatRate: string;
  touOnPeak: string;
  touOffPeak: string;
  waterRate: string;
  saving: boolean;
  onChangeRateMode: (mode: ElectricityRateMode) => void;
  onChangeFlatRate: (value: string) => void;
  onChangeTouOnPeak: (value: string) => void;
  onChangeTouOffPeak: (value: string) => void;
  onChangeWaterRate: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function TariffSettingsForm({
  rateMode,
  flatRate,
  touOnPeak,
  touOffPeak,
  waterRate,
  saving,
  onChangeRateMode,
  onChangeFlatRate,
  onChangeTouOnPeak,
  onChangeTouOffPeak,
  onChangeWaterRate,
  onSubmit,
}: TariffSettingsFormProps) {
  return (
    <form onSubmit={onSubmit} className="sf-glass space-y-3.5 rounded-2xl p-5">
      <div>
        <h2 className="text-base font-bold text-white">Utility Tariffs (`store_settings`)</h2>
        <p className="text-xs text-slate-400">
          ปรับอัตราค่าไฟ (FLAT / TOU) และค่าน้ำประปาตามบิลจริง (`Decimal128`)
        </p>
      </div>

      <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-1">
        {(["FLAT", "TOU"] as ElectricityRateMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => onChangeRateMode(mode)}
            className={`rounded-lg py-1.5 text-xs font-semibold transition ${
              rateMode === mode ? "bg-white/14 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {mode === "FLAT" ? "FLAT (คงที่)" : "TOU (Peak / Off-Peak)"}
          </button>
        ))}
      </div>

      {rateMode === "FLAT" ? (
        <div>
          <label htmlFor="tariff-flat" className="block text-xs font-semibold text-slate-300">
            ค่าไฟคงที่ (บาท / kWh)
          </label>
          <input
            id="tariff-flat"
            type="text"
            value={flatRate}
            onChange={(e) => onChangeFlatRate(e.target.value)}
            className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
          />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="tariff-onpeak" className="block text-xs font-semibold text-slate-300">
              On-Peak (จ.–ศ. 09–22)
            </label>
            <input
              id="tariff-onpeak"
              type="text"
              value={touOnPeak}
              onChange={(e) => onChangeTouOnPeak(e.target.value)}
              className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="tariff-offpeak" className="block text-xs font-semibold text-slate-300">
              Off-Peak (กลางคืน/ส.–อา.)
            </label>
            <input
              id="tariff-offpeak"
              type="text"
              value={touOffPeak}
              onChange={(e) => onChangeTouOffPeak(e.target.value)}
              className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
            />
          </div>
        </div>
      )}

      <div>
        <label htmlFor="tariff-water" className="block text-xs font-semibold text-slate-300">
          ค่าน้ำประปา (บาท / ลบ.ม. = 1,000 ลิตร)
        </label>
        <input
          id="tariff-water"
          type="text"
          value={waterRate}
          onChange={(e) => onChangeWaterRate(e.target.value)}
          className="sf-input mt-1 w-full rounded-xl px-3 py-2 font-mono text-sm tabular-nums"
        />
      </div>

      <button
        type="submit"
        disabled={saving}
        className="w-full rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-4 py-2.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
      >
        {saving ? "Saving..." : "บันทึกอัตราค่าไฟ/น้ำ"}
      </button>
    </form>
  );
}
