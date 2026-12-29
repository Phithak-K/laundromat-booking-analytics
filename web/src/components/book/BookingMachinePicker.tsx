"use client";

import { EmptyState } from "@/components/EmptyState";
import { ShopFloorBay } from "@/components/ShopFloorBay";
import type { LiveSocketStatus } from "@/lib/useLiveUpdates";
import type {
  BookingMode,
  MachineOut,
  MachineType,
  TelemetryRecordOut,
} from "@/types/domain";

export type MachineFilter = "ALL" | MachineType;

interface BookingMachinePickerProps {
  machines: MachineOut[];
  visibleMachines: MachineOut[];
  filterType: MachineFilter;
  bookingMode: BookingMode;
  selectedMachineId: string;
  wsStatus: LiveSocketStatus;
  liveTelemetryByMachine: Record<string, TelemetryRecordOut>;
  onChangeBookingMode: (mode: BookingMode) => void;
  onChangeFilterType: (filter: MachineFilter) => void;
  onSelectMachine: (machine: MachineOut) => void;
  onRefresh: () => void;
}

export function BookingMachinePicker({
  machines,
  visibleMachines,
  filterType,
  bookingMode,
  selectedMachineId,
  wsStatus,
  liveTelemetryByMachine,
  onChangeBookingMode,
  onChangeFilterType,
  onSelectMachine,
  onRefresh,
}: BookingMachinePickerProps) {
  return (
    <>
      {/* Booking Mode Selector (Immediate vs Scheduled with Separate Pickup) */}
      <section className="sf-glass rounded-2xl p-2">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onChangeBookingMode("IMMEDIATE")}
            className={`rounded-xl px-3 py-2.5 text-left transition ${
              bookingMode === "IMMEDIATE"
                ? "border border-cyan-400/45 bg-cyan-500/18 text-white shadow-xs"
                : "border border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
            }`}
          >
            <p className="text-xs font-bold">จองใช้ทันที</p>
            <p className="mt-0.5 text-[10px] opacity-80">ล็อกเครื่องว่าง 5 นาที (Redis TTL)</p>
          </button>
          <button
            type="button"
            onClick={() => onChangeBookingMode("SCHEDULED")}
            className={`rounded-xl px-3 py-2.5 text-left transition ${
              bookingMode === "SCHEDULED"
                ? "border border-indigo-400/50 bg-indigo-500/20 text-white shadow-xs"
                : "border border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
            }`}
          >
            <p className="text-xs font-bold">จองล่วงหน้า + แยกเวลารับ</p>
            <p className="mt-0.5 text-[10px] opacity-80">เลือกเวลาซัก &amp; นัดรับทีหลังได้</p>
          </button>
        </div>
      </section>

      {/* Machine List + Type Filter */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-white">
              {bookingMode === "SCHEDULED"
                ? "1. เลือกตู้ที่ต้องการจองล่วงหน้า"
                : "1. เลือกเครื่องที่ว่าง"}
            </h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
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
              {wsStatus === "connected" ? "Live WS" : "Offline"}
            </span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="text-xs font-semibold text-cyan-300 transition hover:text-cyan-200"
          >
            รีเฟรช
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-1">
          {(
            [
              { value: "ALL", label: "ทั้งหมด" },
              { value: "WASHER", label: "เครื่องซัก" },
              { value: "DRYER", label: "เครื่องอบ" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => onChangeFilterType(tab.value)}
              className={`rounded-lg py-2 text-xs font-semibold transition ${
                filterType === tab.value
                  ? "bg-white/12 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {bookingMode === "SCHEDULED" ? (
          <p className="text-[11px] text-indigo-200/85">
            โหมดจองล่วงหน้า: เลือกได้ทุกตู้ที่เปิดให้บริการ (แม้กำลังปั่นอยู่ตอนนี้)
            ระบบจะเช็กกันช่วงเวลาซ้อนทับให้อัตโนมัติ
          </p>
        ) : null}

        {visibleMachines.length === 0 ? (
          <EmptyState
            title="ไม่พบเครื่องในหมวดนี้"
            description="ลองเลือกแท็บทั้งหมด หรือเพิ่มเครื่องใหม่ผ่าน POST /api/machines"
          />
        ) : (
          <ShopFloorBay
            machines={machines}
            filterType={filterType}
            selectedMachineId={selectedMachineId}
            selectableOnlyAvailable={bookingMode === "IMMEDIATE"}
            compactLayout
            telemetryByMachine={liveTelemetryByMachine}
            onSelectMachine={onSelectMachine}
          />
        )}
      </section>
    </>
  );
}
