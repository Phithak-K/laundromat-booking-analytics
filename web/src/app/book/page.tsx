"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { CoinAcceptor } from "@/components/CoinAcceptor";
import { CustomerAuthGate } from "@/components/CustomerAuthGate";
import { CycleCountdown } from "@/components/CycleCountdown";
import { EmptyState } from "@/components/EmptyState";
import { HoldCountdown } from "@/components/HoldCountdown";
import { LiveWeatherBadge } from "@/components/LiveWeatherBadge";
import {
  ScheduleBookingFields,
  getDefaultScheduleInputs,
} from "@/components/ScheduleBookingFields";
import { ShopFloorBay } from "@/components/ShopFloorBay";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  createBooking,
  getCurrentCustomer,
  getStoredCustomerToken,
  listActiveCycles,
  listBookings,
  listHoldingSlots,
  listMachineSchedule,
  listMachines,
  logoutCustomer,
  releaseHoldingSlot,
  sendTestEmail,
  setStoredCustomerToken,
  startMultiCycles,
  transitionBooking,
  unloadMachine,
} from "@/lib/api";
import {
  formatClockTime,
  formatDateTime,
  formatScheduleWindow,
  formatThb,
  localDateTimeInputToIso,
  parseDecimalDisplay,
} from "@/lib/format";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type {
  ActiveCycleInfo,
  BookingMode,
  BookingOut,
  BookingStatus,
  CustomerUserOut,
  CycleTimingMode,
  HoldingSlotOut,
  MachineOut,
  MachineScheduleSlotOut,
  MachineType,
  PaymentMethod,
  TelemetryRecordOut,
  WaterTemperature,
} from "@/types/domain";

type MachineFilter = "ALL" | MachineType;

const TEMP_BUTTON_ACTIVE: Record<WaterTemperature, string> = {
  COLD: "border-cyan-400/50 bg-cyan-500/20 text-cyan-100",
  WARM: "border-amber-400/50 bg-amber-500/20 text-amber-100",
  HOT: "border-rose-400/50 bg-rose-500/20 text-rose-100",
};

export default function CustomerBookPage() {
  const [currentUser, setCurrentUser] = useState<CustomerUserOut | null>(null);
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [testingEmail, setTestingEmail] = useState<boolean>(false);
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [bookings, setBookings] = useState<BookingOut[]>([]);
  const [holdingSlots, setHoldingSlots] = useState<HoldingSlotOut[]>([]);
  const [activeCycles, setActiveCycles] = useState<ActiveCycleInfo[]>([]);
  const [liveTelemetryByMachine, setLiveTelemetryByMachine] = useState<
    Record<string, TelemetryRecordOut>
  >({});
  const [filterType, setFilterType] = useState<MachineFilter>("ALL");
  const [bookingMode, setBookingMode] = useState<BookingMode>("IMMEDIATE");
  const [selectedMachineId, setSelectedMachineId] = useState<string>("");
  const [waterTemp, setWaterTemp] = useState<WaterTemperature>("COLD");
  const [customerAlias, setCustomerAlias] = useState<string>("");
  const [washStartLocal, setWashStartLocal] = useState<string>(
    () => getDefaultScheduleInputs(null).washStartLocal
  );
  const [pickupLocal, setPickupLocal] = useState<string>(
    () => getDefaultScheduleInputs(null).pickupLocal
  );
  const [scheduleSlots, setScheduleSlots] = useState<MachineScheduleSlotOut[]>([]);
  const [loadingSchedule, setLoadingSchedule] = useState<boolean>(false);
  const [pinBySlot, setPinBySlot] = useState<Record<string, string>>({});
  const [coinByBooking, setCoinByBooking] = useState<Record<string, number>>({});
  const [payMethodByBooking, setPayMethodByBooking] = useState<Record<string, PaymentMethod>>({});
  const [modeByBooking, setModeByBooking] = useState<Record<string, CycleTimingMode>>({});

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      const token = getStoredCustomerToken();
      if (!token) {
        if (active) {
          setAuthChecked(true);
        }
        return;
      }
      try {
        const user = await getCurrentCustomer();
        if (active) {
          setCurrentUser(user);
          setCustomerAlias(user.display_name);
        }
      } catch {
        setStoredCustomerToken(null);
        if (active) {
          setCurrentUser(null);
        }
      } finally {
        if (active) {
          setAuthChecked(true);
        }
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const [machineData, bookingData, slotData, activeData] = await Promise.all([
          listMachines(),
          currentUser ? listBookings({ mine: true, limit: 15 }) : Promise.resolve([]),
          listHoldingSlots(),
          listActiveCycles(),
        ]);
        setMachines(machineData);
        setBookings(bookingData);
        setHoldingSlots(slotData);
        setActiveCycles(activeData);

        const firstAvailable = machineData.find((m) => m.status === "AVAILABLE");
        if (firstAvailable && !selectedMachineId) {
          setSelectedMachineId(firstAvailable.id);
          const defaultTemp = firstAvailable.supported_temps[0];
          if (defaultTemp) {
            setWaterTemp(defaultTemp);
          }
        }
      } catch (err: unknown) {
        const msg =
          err instanceof ApiError
            ? err.detail
            : err instanceof Error
              ? err.message
              : "Failed to fetch machines/bookings";
        setError(msg);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [selectedMachineId, currentUser]
  );

  const loadMachineSchedule = useCallback(async (machineId: string) => {
    if (!machineId) {
      setScheduleSlots([]);
      return;
    }
    setLoadingSchedule(true);
    try {
      const slots = await listMachineSchedule(machineId);
      setScheduleSlots(slots);
    } catch {
      setScheduleSlots([]);
    } finally {
      setLoadingSchedule(false);
    }
  }, []);

  useEffect(() => {
    if (authChecked) {
      void loadData(false);
    }
  }, [authChecked, loadData]);

  useEffect(() => {
    if (selectedMachineId) {
      void loadMachineSchedule(selectedMachineId);
    } else {
      setScheduleSlots([]);
    }
  }, [selectedMachineId, loadMachineSchedule]);

  const handleLiveTelemetry = useCallback((record: TelemetryRecordOut) => {
    setLiveTelemetryByMachine((prev) => ({
      ...prev,
      [record.meta.machine_id]: record,
    }));
  }, []);

  const wsStatus = useLiveUpdates(
    () => {
      void loadData(true);
      if (selectedMachineId) {
        void loadMachineSchedule(selectedMachineId);
      }
    },
    ["change_stream"],
    handleLiveTelemetry
  );

  const visibleMachines =
    filterType === "ALL"
      ? machines
      : machines.filter((m) => m.machine_type === filterType);

  const selectedMachine = machines.find((m) => m.id === selectedMachineId) ?? null;

  const slotByCode = new Map<string, HoldingSlotOut>(
    holdingSlots.map((slot) => [slot.slot_code, slot])
  );
  const activeCycleByMachineId = new Map<string, ActiveCycleInfo>(
    activeCycles.map((cycle) => [cycle.machine_id, cycle])
  );

  const handleSelectMachine = useCallback((machine: MachineOut) => {
    setSelectedMachineId(machine.id);
    setWaterTemp((prev) => {
      if (machine.supported_temps.includes(prev)) {
        return prev;
      }
      return machine.supported_temps[0] ?? prev;
    });
  }, []);

  const handleChangeBookingMode = useCallback(
    (nextMode: BookingMode) => {
      setBookingMode(nextMode);
      setError(null);
      if (nextMode === "SCHEDULED") {
        const current = machines.find((m) => m.id === selectedMachineId);
        const target =
          current && current.status !== "OFFLINE" && current.status !== "MAINTENANCE"
            ? current
            : machines.find((m) => m.status !== "OFFLINE" && m.status !== "MAINTENANCE") ?? null;
        if (target && target.id !== selectedMachineId) {
          handleSelectMachine(target);
        }
        const defaults = getDefaultScheduleInputs(target);
        setWashStartLocal(defaults.washStartLocal);
        setPickupLocal(defaults.pickupLocal);
      } else {
        const current = machines.find((m) => m.id === selectedMachineId);
        if (!current || current.status !== "AVAILABLE") {
          const firstAvail = machines.find((m) => m.status === "AVAILABLE") ?? null;
          if (firstAvail) {
            handleSelectMachine(firstAvail);
          } else {
            setSelectedMachineId("");
          }
        }
      }
    },
    [machines, selectedMachineId, handleSelectMachine]
  );

  // Display-only preview matching backend Decimal pricing rules
  const previewBase = selectedMachine ? parseDecimalDisplay(selectedMachine.pricing.base_price_thb) : 0;
  const previewSurcharge = selectedMachine
    ? waterTemp === "HOT"
      ? parseDecimalDisplay(selectedMachine.pricing.hot_surcharge_thb)
      : waterTemp === "WARM"
        ? parseDecimalDisplay(selectedMachine.pricing.warm_surcharge_thb)
        : 0
    : 0;
  const previewTotal = (previewBase + previewSurcharge).toFixed(2);

  async function handleLogout() {
    try {
      await logoutCustomer();
    } catch {
      // Clear local session even if server request fails
    }
    setStoredCustomerToken(null);
    setCurrentUser(null);
    setBookings([]);
    setCustomerAlias("");
    setFeedback("ออกจากระบบเรียบร้อยแล้ว");
  }

  async function handleSendTestEmail() {
    setTestingEmail(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await sendTestEmail();
      if (res.sent) {
        setFeedback(`ส่งอีเมลทดสอบจาก SpinFlow Smart Laundromat ไปยัง ${res.recipient} สำเร็จแล้ว! ลองเช็กกล่องจดหมายได้เลย`);
      } else {
        setError(`ไม่สามารถส่งอีเมลได้ (${res.detail})`);
      }
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "Failed to send test email");
    } finally {
      setTestingEmail(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentUser || !selectedMachineId || !customerAlias.trim()) {
      return;
    }

    let washStartIso: string | null = null;
    let pickupIso: string | null = null;
    if (bookingMode === "SCHEDULED") {
      washStartIso = localDateTimeInputToIso(washStartLocal);
      pickupIso = localDateTimeInputToIso(pickupLocal);
      if (!washStartIso || !pickupIso) {
        setError("กรุณาระบุเวลาเริ่มซักและเวลานัดรับผ้าให้ถูกต้อง");
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    setFeedback(null);
    try {
      const created = await createBooking({
        machine_id: selectedMachineId,
        customer_alias: customerAlias.trim(),
        water_temp: waterTemp,
        booking_mode: bookingMode,
        wash_start_at: washStartIso,
        pickup_scheduled_at: pickupIso,
      });
      if (created.booking_mode === "SCHEDULED") {
        setFeedback(
          `จองคิวล่วงหน้า ${created.booking_code} สำเร็จ (${formatThb(created.pricing_snapshot.total_thb)}) · ซัก ${formatScheduleWindow(created.wash_start_at, created.wash_end_at)} · นัดรับ ${formatDateTime(created.pickup_scheduled_at)} — ส่งแจ้งเตือนไปยัง ${currentUser.email} แล้ว`
        );
        await loadMachineSchedule(selectedMachineId);
      } else {
        setFeedback(
          `จองคิว ${created.booking_code} สำเร็จ (${formatThb(created.pricing_snapshot.total_thb)}) — ส่งแจ้งเตือนไปยัง ${currentUser.email} แล้ว กรุณา Check-in ภายใน 5 นาที`
        );
        setSelectedMachineId("");
      }
      await loadData(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to create booking";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransition(bookingId: string, targetStatus: BookingStatus, label: string) {
    setBusyBookingId(bookingId);
    setError(null);
    setFeedback(null);
    try {
      const updated = await transitionBooking(bookingId, { target_status: targetStatus });
      setFeedback(`${label}สำเร็จ — ${updated.booking_code} (${updated.status})`);
      await loadData(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to update booking";
      setError(msg);
    } finally {
      setBusyBookingId(null);
    }
  }

  async function handlePayAndStartBooking(booking: BookingOut) {
    const required = parseDecimalDisplay(booking.pricing_snapshot.total_thb);
    const inserted = coinByBooking[booking.id] ?? 0;
    const method = payMethodByBooking[booking.id] ?? "COIN";
    const mode = modeByBooking[booking.id] ?? "DEMO";

    if (inserted < required) {
      setError(`กรุณาหยอดเหรียญหรือสแกน QR ให้ครบ ${formatThb(required.toFixed(2))} ก่อนกดเริ่มซัก`);
      return;
    }

    setBusyBookingId(booking.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await startMultiCycles({
        cycles: [
          {
            machine_id: booking.machine_id,
            water_temp: booking.water_temp,
            mode,
            duration_minutes: 30,
            step_delay_ms: 1700,
            stagger_delay_ms: 0,
            realtime_tick_seconds: 15,
            payment_method: method,
            payment_inserted_thb: inserted.toFixed(2),
            booking_id: booking.id,
          },
        ],
      });
      setCoinByBooking((prev) => ({ ...prev, [booking.id]: 0 }));
      const started = res.started[0];
      const changeVal = started ? parseDecimalDisplay(started.change_returned_thb) : 0;
      const changeText =
        changeVal > 0 ? ` · เงินทอน ${formatThb(started?.change_returned_thb ?? "0.00")}` : "";
      const timingText =
        mode === "REALTIME"
          ? `โหมดเวลาจริง 30 นาที (เสร็จเวลา ${formatClockTime(started?.estimated_finish_at)})`
          : "โหมดเดโม่เร็ว (~10 วินาที — จบเป็น WASH_COMPLETED อัตโนมัติ)";
      setFeedback(
        `ชำระเงิน ${formatThb(inserted.toFixed(2))}${changeText} และเริ่มซัก ${booking.machine_code} แล้ว (${timingText})`
      );
      await loadData(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to start machine cycle";
      setError(msg);
    } finally {
      setBusyBookingId(null);
    }
  }

  async function handleUnloadBookedMachine(booking: BookingOut) {
    setBusyBookingId(booking.id);
    setError(null);
    setFeedback(null);
    try {
      await unloadMachine(booking.machine_id);
      setFeedback(
        `เปิดประตูเอาผ้าออกจากเครื่อง ${booking.machine_code} เรียบร้อย — ตั๋ว ${booking.booking_code} เสร็จสมบูรณ์ และเครื่องกลับเป็น AVAILABLE แล้ว`
      );
      await loadData(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to unload machine";
      setError(msg);
    } finally {
      setBusyBookingId(null);
    }
  }

  async function handleHoldingPickup(booking: BookingOut, slot: HoldingSlotOut) {
    setBusyBookingId(booking.id);
    setError(null);
    setFeedback(null);
    try {
      const pinValue = slot.slot_type === "LOCKER" ? (pinBySlot[slot.slot_code] ?? "").trim() : undefined;
      await releaseHoldingSlot(slot.slot_code, {
        pin: pinValue || null,
        manual_override: false,
      });
      setFeedback(`รับผ้าคืนจากช่อง ${slot.slot_code} เรียบร้อย (${booking.booking_code} COMPLETED)`);
      setPinBySlot((prev) => ({ ...prev, [slot.slot_code]: "" }));
      await loadData(true);
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to release holding slot";
      setError(msg);
    } finally {
      setBusyBookingId(null);
    }
  }

  return (
    <AppShell
      title="จองคิวเครื่องซัก / อบผ้า"
      subtitle="เลือกจองใช้ทันที (ล็อก 5 นาที) หรือจองล่วงหน้าพร้อมแยกเวลารับผ้า + แจ้งเตือนทางอีเมล"
      maxWidthClass="max-w-md"
    >
      {loading ? (
        <div className="sf-glass rounded-2xl p-6 text-center text-sm text-slate-400">
          Loading machines from /api/machines...
        </div>
      ) : error && machines.length === 0 ? (
        <EmptyState
          tone="error"
          title="Unable to load machines"
          description={error}
          onRetry={() => void loadData()}
        />
      ) : (
        <div className="space-y-6">
          {/* Live Weather & Signed-In Customer Status */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <LiveWeatherBadge />
            {currentUser ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:border-rose-400/35 hover:text-rose-200"
              >
                ออกจากระบบ
              </button>
            ) : null}
          </div>

          {currentUser ? (
            <div className="sf-glass flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-white truncate">
                  สวัสดีคุณ {currentUser.display_name}
                </p>
                <p className="text-[11px] text-emerald-300 truncate">
                  แจ้งเตือนอีเมลเปิดอยู่ ✓ · {currentUser.email}
                </p>
              </div>
              <button
                type="button"
                disabled={testingEmail}
                onClick={() => void handleSendTestEmail()}
                className="shrink-0 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                {testingEmail ? "กำลังส่ง..." : "ทดสอบส่งเมล"}
              </button>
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

          {/* Booking Mode Selector (Immediate vs Scheduled with Separate Pickup) */}
          <section className="sf-glass rounded-2xl p-2">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => handleChangeBookingMode("IMMEDIATE")}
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
                onClick={() => handleChangeBookingMode("SCHEDULED")}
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
                onClick={() => void loadData()}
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
                  onClick={() => setFilterType(tab.value)}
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
                โหมดจองล่วงหน้า: เลือกได้ทุกตู้ที่เปิดให้บริการ (แม้กำลังปั่นอยู่ตอนนี้) ระบบจะเช็กกันช่วงเวลาซ้อนทับให้อัตโนมัติ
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
                onSelectMachine={handleSelectMachine}
              />
            )}
          </section>

          {/* Require Customer Login before Booking & Ticket Control */}
          {!currentUser ? (
            <CustomerAuthGate
              onAuthenticated={(user) => {
                setCurrentUser(user);
                setCustomerAlias(user.display_name);
                setFeedback(
                  `เข้าสู่ระบบสำเร็จในชื่อ ${user.display_name} — ระบบจะส่งแจ้งเตือนไปยัง ${user.email} อัตโนมัติ`
                );
              }}
            />
          ) : (
            <>
              {/* Booking Form with Live Price Preview */}
              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="sf-glass-elevated space-y-4 rounded-2xl p-4"
              >
                <h2 className="text-sm font-bold text-white">
                  {bookingMode === "SCHEDULED"
                    ? "2. กำหนดเวลาซัก & เวลานัดรับผ้า (กันคิวซ้อนอัตโนมัติ)"
                    : "2. ยืนยันการจอง (ล็อกคิว 5 นาที + แจ้งเตือนเมล)"}
                </h2>

            <div>
              <label htmlFor="customer-alias" className="block text-xs font-semibold text-slate-300">
                ชื่อเล่น / ข้อมูลอ้างอิง
              </label>
              <input
                id="customer-alias"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={customerAlias}
                onChange={(e) => setCustomerAlias(e.target.value)}
                placeholder="เช่น คุณมิ้นท์"
                className="sf-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <span className="block text-xs font-semibold text-slate-300">อุณหภูมิน้ำ</span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {(["COLD", "WARM", "HOT"] as WaterTemperature[]).map((temp) => {
                  const supported = selectedMachine
                    ? selectedMachine.supported_temps.includes(temp)
                    : true;
                  const active = waterTemp === temp;
                  const surchargeText =
                    selectedMachine && temp === "WARM"
                      ? `+${formatThb(selectedMachine.pricing.warm_surcharge_thb)}`
                      : selectedMachine && temp === "HOT"
                        ? `+${formatThb(selectedMachine.pricing.hot_surcharge_thb)}`
                        : "ปกติ";
                  return (
                    <button
                      key={temp}
                      type="button"
                      disabled={!supported}
                      onClick={() => setWaterTemp(temp)}
                      className={`rounded-xl border px-2 py-2.5 text-xs font-semibold transition ${
                        active
                          ? TEMP_BUTTON_ACTIVE[temp]
                          : supported
                            ? "border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25 hover:bg-white/[0.07]"
                            : "cursor-not-allowed border-white/[0.05] bg-white/[0.015] text-slate-600"
                      }`}
                    >
                      <div>{temp}</div>
                      <div className="mt-0.5 text-[10px] tabular-nums opacity-80">
                        {supported ? surchargeText : "ไม่รองรับ"}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {bookingMode === "SCHEDULED" ? (
              <ScheduleBookingFields
                machine={selectedMachine}
                scheduleSlots={scheduleSlots}
                loadingSchedule={loadingSchedule}
                washStartLocal={washStartLocal}
                pickupLocal={pickupLocal}
                onChangeWashStartLocal={setWashStartLocal}
                onChangePickupLocal={setPickupLocal}
              />
            ) : null}

            {selectedMachine ? (
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 text-xs tabular-nums">
                <div className="flex justify-between text-slate-400">
                  <span>ค่าบริการฐาน ({selectedMachine.code})</span>
                  <span className="text-slate-200">
                    {formatThb(selectedMachine.pricing.base_price_thb)}
                  </span>
                </div>
                <div className="mt-1.5 flex justify-between text-slate-400">
                  <span>ส่วนต่างอุณหภูมิน้ำ ({waterTemp})</span>
                  <span className="text-slate-200">{formatThb(previewSurcharge.toFixed(2))}</span>
                </div>
                <div className="mt-2.5 flex justify-between border-t border-white/10 pt-2.5 text-sm font-bold text-white">
                  <span>ยอดรวมสุทธิ (ไม่มีค่าปรับล่วงเวลา)</span>
                  <span className="text-cyan-300">{formatThb(previewTotal)}</span>
                </div>
              </div>
            ) : null}

            <button
              type="submit"
              disabled={submitting || !selectedMachineId || !customerAlias.trim()}
              className="w-full rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 px-4 py-3 text-sm font-semibold text-white shadow-[0_8px_24px_-6px_rgba(34,211,238,0.55)] transition hover:from-cyan-400 hover:to-indigo-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {submitting
                ? "กำลังตรวจสอบคิวซ้อน & บันทึกลง MongoDB..."
                : bookingMode === "SCHEDULED"
                  ? "ยืนยันจองเวลาล่วงหน้า + แยกเวลารับผ้า"
                  : "จองคิว (ล็อกเครื่อง 5 นาที)"}
            </button>
          </form>

          {/* Booking Tickets with Interactive Actions */}
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-white">
              ตั๋วจองของฉัน <span className="tabular-nums text-slate-400">({bookings.length})</span>
            </h2>
            {bookings.length === 0 ? (
              <EmptyState
                title="ยังไม่มีตั๋วจอง"
                description="เมื่อสร้างการจองใหม่ ระบบจะแสดงตั๋วจองและปุ่มดำเนินการที่นี่"
              />
            ) : (
              <div className="space-y-3">
                {bookings.map((booking) => {
                  const isBusy = busyBookingId === booking.id;
                  const holdingSlot = booking.holding_slot_code
                    ? slotByCode.get(booking.holding_slot_code) ?? null
                    : null;

                  return (
                    <div
                      key={booking.id}
                      className="sf-glass rounded-2xl p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-mono text-sm font-bold text-white">
                              {booking.booking_code}
                            </p>
                            {booking.booking_mode === "SCHEDULED" ? (
                              <span className="rounded-full border border-indigo-400/40 bg-indigo-500/18 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                                จองล่วงหน้า
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-400">
                            <span className="font-semibold text-slate-200">
                              {booking.machine_code}
                            </span>{" "}
                            · {booking.water_temp} · {booking.customer_alias}
                          </p>
                        </div>
                        <StatusBadge status={booking.status} />
                      </div>

                      {booking.wash_start_at && booking.wash_end_at ? (
                        <div className="mt-2.5 space-y-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] tabular-nums">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-400">ช่วงเวลาซัก:</span>
                            <span className="font-semibold text-cyan-200">
                              {formatScheduleWindow(booking.wash_start_at, booking.wash_end_at)}
                            </span>
                          </div>
                          {booking.pickup_scheduled_at ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-400">เวลานัดรับผ้า:</span>
                              <span className="font-semibold text-violet-200">
                                {formatDateTime(booking.pickup_scheduled_at)}
                              </span>
                            </div>
                          ) : null}
                          {booking.auto_hold_after_wash ? (
                            <p className="pt-1 text-[10px] font-semibold text-violet-300">
                              ✓ ฝากพักผ้าฟรีอัตโนมัติ (BASKET/LOCKER ไม่มีค่าปรับล่วงเวลา)
                            </p>
                          ) : null}
                        </div>
                      ) : null}

                      {booking.status === "RESERVED" ? (
                        booking.booking_mode === "SCHEDULED" ? (
                          <div className="mt-2.5 rounded-xl border border-indigo-400/30 bg-indigo-500/12 px-3 py-2 text-[11px] tabular-nums text-indigo-200">
                            คิวล่วงหน้า — กรุณา Check-in หน้าร้านก่อน{" "}
                            <strong className="text-white">
                              {formatDateTime(booking.hold_expires_at)}
                            </strong>
                          </div>
                        ) : (
                          <HoldCountdown expiresAt={booking.hold_expires_at} />
                        )
                      ) : null}

                      {/* State-based actions */}
                      {booking.status === "RESERVED" ? (
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "CHECKED_IN", "Check-in หน้าร้าน")
                            }
                            className="rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-3 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30 disabled:opacity-50"
                          >
                            Check-in หน้าร้าน
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleTransition(booking.id, "CANCELLED", "ยกเลิกคิว")
                            }
                            className="rounded-xl border border-rose-400/30 bg-rose-500/12 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            ยกเลิกคิว
                          </button>
                        </div>
                      ) : null}

                      {booking.status === "CHECKED_IN" ? (
                        <div className="mt-3 space-y-2.5">
                          <CoinAcceptor
                            compact
                            requiredThb={parseDecimalDisplay(booking.pricing_snapshot.total_thb)}
                            insertedThb={coinByBooking[booking.id] ?? 0}
                            paymentMethod={payMethodByBooking[booking.id] ?? "COIN"}
                            onChangePaymentMethod={(method) =>
                              setPayMethodByBooking((prev) => ({ ...prev, [booking.id]: method }))
                            }
                            onInsertAmount={(amt) =>
                              setCoinByBooking((prev) => ({
                                ...prev,
                                [booking.id]: Number(((prev[booking.id] ?? 0) + amt).toFixed(2)),
                              }))
                            }
                            onExactInsert={() =>
                              setCoinByBooking((prev) => ({
                                ...prev,
                                [booking.id]: parseDecimalDisplay(booking.pricing_snapshot.total_thb),
                              }))
                            }
                            onRefund={() =>
                              setCoinByBooking((prev) => ({ ...prev, [booking.id]: 0 }))
                            }
                            disabled={isBusy}
                          />

                          {/* Choose Fast Demo (~10s) or Real-Time (30m) auto-running cycle */}
                          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#09090f]/70 p-1 text-[11px]">
                            <button
                              type="button"
                              onClick={() =>
                                setModeByBooking((prev) => ({ ...prev, [booking.id]: "DEMO" }))
                              }
                              className={`rounded-lg py-1.5 font-semibold transition ${
                                (modeByBooking[booking.id] ?? "DEMO") === "DEMO"
                                  ? "bg-violet-500/25 text-violet-100"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              เดโม่เร็ว (~10 วิ)
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setModeByBooking((prev) => ({ ...prev, [booking.id]: "REALTIME" }))
                              }
                              className={`rounded-lg py-1.5 font-semibold transition ${
                                modeByBooking[booking.id] === "REALTIME"
                                  ? "bg-emerald-500/25 text-emerald-100"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              เวลาจริง (30 น.)
                            </button>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={
                                isBusy ||
                                (coinByBooking[booking.id] ?? 0) <
                                  parseDecimalDisplay(booking.pricing_snapshot.total_thb)
                              }
                              onClick={() => void handlePayAndStartBooking(booking)}
                              className="rounded-xl border border-indigo-400/40 bg-indigo-500/25 px-3 py-2 text-xs font-semibold text-indigo-100 transition hover:bg-indigo-500/35 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {(coinByBooking[booking.id] ?? 0) >=
                              parseDecimalDisplay(booking.pricing_snapshot.total_thb)
                                ? "ชำระเงิน & เริ่มซัก ✓"
                                : "หยอดเหรียญให้ครบก่อน"}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleTransition(booking.id, "CANCELLED", "ยกเลิก")
                              }
                              className="rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/[0.09] disabled:opacity-50"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {booking.status === "RUNNING" ? (
                        <div className="mt-3 space-y-2">
                          {(() => {
                            const activeCycle = activeCycleByMachineId.get(booking.machine_id);
                            if (activeCycle) {
                              return (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/35 bg-cyan-500/10 px-3 py-2 text-xs">
                                  <span className="font-semibold text-cyan-200">
                                    กำลังทำงานอัตโนมัติ:
                                  </span>
                                  <CycleCountdown
                                    estimatedFinishAt={activeCycle.estimated_finish_at}
                                    durationSecondsTotal={activeCycle.duration_seconds_total}
                                    mode={activeCycle.mode}
                                  />
                                </div>
                              );
                            }
                            return (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleTransition(
                                    booking.id,
                                    "WASH_COMPLETED",
                                    "จำลองซักเสร็จ"
                                  )
                                }
                                className="w-full rounded-xl border border-violet-400/40 bg-violet-500/20 px-3 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/30 disabled:opacity-50"
                              >
                                จำลองซักเสร็จ (Manual → +1 cycle_count)
                              </button>
                            );
                          })()}
                        </div>
                      ) : null}

                      {booking.status === "WASH_COMPLETED" ? (
                        <div className="mt-3 space-y-2">
                          <p className="text-[11px] text-slate-400">
                            ซักเสร็จแล้ว (Grace Period 15 นาที ไม่มีค่าปรับ — เปิดประตูเอาผ้าออกเพื่อให้เครื่องกลับเป็น AVAILABLE)
                          </p>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleUnloadBookedMachine(booking)}
                            className="w-full rounded-xl border border-emerald-400/40 bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-50"
                          >
                            เปิดประตูเอาผ้าออกจากเครื่อง (คืนสถานะ AVAILABLE)
                          </button>
                        </div>
                      ) : null}

                      {booking.status === "MOVED_TO_HOLDING" && holdingSlot ? (
                        <div className="mt-3 space-y-2.5 rounded-xl border border-pink-400/30 bg-pink-500/10 p-3">
                          <p className="text-xs font-semibold text-pink-200">
                            ผ้าถูกย้ายไปช่อง {holdingSlot.slot_code} ({holdingSlot.slot_type} ·{" "}
                            {holdingSlot.zone})
                          </p>
                          {holdingSlot.slot_type === "LOCKER" ? (
                            <div className="flex gap-2">
                              <input
                                type="text"
                                inputMode="numeric"
                                maxLength={4}
                                placeholder="PIN 4 หลัก"
                                value={pinBySlot[holdingSlot.slot_code] ?? ""}
                                onChange={(e) =>
                                  setPinBySlot((prev) => ({
                                    ...prev,
                                    [holdingSlot.slot_code]: e.target.value.replace(/\D/g, ""),
                                  }))
                                }
                                className="sf-input w-28 rounded-lg px-2.5 py-2 font-mono text-xs tabular-nums tracking-widest"
                              />
                              <button
                                type="button"
                                disabled={isBusy || (pinBySlot[holdingSlot.slot_code] ?? "").length !== 4}
                                onClick={() => void handleHoldingPickup(booking, holdingSlot)}
                                className="flex-1 rounded-lg border border-pink-400/40 bg-pink-500/25 px-3 py-2 text-xs font-semibold text-pink-100 transition hover:bg-pink-500/35 disabled:opacity-45"
                              >
                                ปลดล็อก & รับผ้าคืน
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleHoldingPickup(booking, holdingSlot)}
                              className="w-full rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
                            >
                              ยืนยันรับผ้าคืนจากตะกร้า {holdingSlot.slot_code}
                            </button>
                          )}
                        </div>
                      ) : null}

                      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-xs tabular-nums">
                        <span className="text-slate-500">{formatDateTime(booking.created_at)}</span>
                        <span className="font-bold text-white">
                          {formatThb(booking.pricing_snapshot.total_thb)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
            </>
          )}
        </div>
      )}
    </AppShell>
  );
}
