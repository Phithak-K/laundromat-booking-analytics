"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "@/components/AppShell";
import { BookingTicketCard } from "@/components/BookingTicketCard";
import { CustomerAuthGate } from "@/components/CustomerAuthGate";
import { EmptyState } from "@/components/EmptyState";
import { getDefaultScheduleInputs } from "@/components/ScheduleBookingFields";
import { BookingCreateForm } from "@/components/book/BookingCreateForm";
import {
  BookingMachinePicker,
  type MachineFilter,
} from "@/components/book/BookingMachinePicker";
import { CustomerSessionBar } from "@/components/book/CustomerSessionBar";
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
  updateCustomerPreferences,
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
  PaymentMethod,
  TelemetryRecordOut,
  WaterTemperature,
} from "@/types/domain";

export default function CustomerBookPage() {
  const [currentUser, setCurrentUser] = useState<CustomerUserOut | null>(null);
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [testingEmail, setTestingEmail] = useState<boolean>(false);
  const [togglingEmailPref, setTogglingEmailPref] = useState<boolean>(false);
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

  async function handleToggleEmailNotifications(nextEnabled: boolean) {
    setTogglingEmailPref(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await updateCustomerPreferences({
        email_notifications_enabled: nextEnabled,
      });
      setCurrentUser(updated);
      setFeedback(
        updated.email_notifications_enabled
          ? `เปิดรับแจ้งเตือนอีเมลไปยัง ${updated.email} แล้ว`
          : "ปิดการแจ้งเตือนอีเมลชั่วคราวเรียบร้อยแล้ว (เปิดกลับมาได้ตลอดเวลา)"
      );
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Failed to update email preference"
      );
    } finally {
      setTogglingEmailPref(false);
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
          <CustomerSessionBar
            currentUser={currentUser}
            testingEmail={testingEmail}
            togglingEmailPref={togglingEmailPref}
            onLogout={() => void handleLogout()}
            onSendTestEmail={() => void handleSendTestEmail()}
            onToggleEmailNotifications={(next) => void handleToggleEmailNotifications(next)}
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

          <BookingMachinePicker
            machines={machines}
            visibleMachines={visibleMachines}
            filterType={filterType}
            bookingMode={bookingMode}
            selectedMachineId={selectedMachineId}
            wsStatus={wsStatus}
            liveTelemetryByMachine={liveTelemetryByMachine}
            onChangeBookingMode={handleChangeBookingMode}
            onChangeFilterType={setFilterType}
            onSelectMachine={handleSelectMachine}
            onRefresh={() => void loadData()}
          />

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
              <BookingCreateForm
                bookingMode={bookingMode}
                selectedMachine={selectedMachine}
                selectedMachineId={selectedMachineId}
                customerAlias={customerAlias}
                waterTemp={waterTemp}
                scheduleSlots={scheduleSlots}
                loadingSchedule={loadingSchedule}
                washStartLocal={washStartLocal}
                pickupLocal={pickupLocal}
                submitting={submitting}
                onChangeCustomerAlias={setCustomerAlias}
                onChangeWaterTemp={setWaterTemp}
                onChangeWashStartLocal={setWashStartLocal}
                onChangePickupLocal={setPickupLocal}
                onSubmit={(e) => void handleSubmit(e)}
              />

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
                  const holdingSlot = booking.holding_slot_code
                    ? slotByCode.get(booking.holding_slot_code) ?? null
                    : null;

                  return (
                    <BookingTicketCard
                      key={booking.id}
                      booking={booking}
                      isBusy={busyBookingId === booking.id}
                      holdingSlot={holdingSlot}
                      activeCycle={activeCycleByMachineId.get(booking.machine_id)}
                      insertedThb={coinByBooking[booking.id] ?? 0}
                      paymentMethod={payMethodByBooking[booking.id] ?? "COIN"}
                      timingMode={modeByBooking[booking.id] ?? "DEMO"}
                      lockerPin={holdingSlot ? pinBySlot[holdingSlot.slot_code] ?? "" : ""}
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
                      onChangeTimingMode={(mode) =>
                        setModeByBooking((prev) => ({ ...prev, [booking.id]: mode }))
                      }
                      onChangeLockerPin={(pin) => {
                        if (!holdingSlot) {
                          return;
                        }
                        setPinBySlot((prev) => ({ ...prev, [holdingSlot.slot_code]: pin }));
                      }}
                      onTransition={(id, targetStatus, label) =>
                        void handleTransition(id, targetStatus, label)
                      }
                      onPayAndStart={(b) => void handlePayAndStartBooking(b)}
                      onUnloadMachine={(b) => void handleUnloadBookedMachine(b)}
                      onHoldingPickup={(b, slot) => void handleHoldingPickup(b, slot)}
                    />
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
