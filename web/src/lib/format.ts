import type { DecimalString, IsoDateString } from "@/types/domain";

const thbFormatter = new Intl.NumberFormat("th-TH", {
  style: "currency",
  currency: "THB",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const dateTimeFormatter = new Intl.DateTimeFormat("th-TH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Bangkok",
});

const clockTimeFormatter = new Intl.DateTimeFormat("th-TH", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "Asia/Bangkok",
});

const shortTimeFormatter = new Intl.DateTimeFormat("th-TH", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "Asia/Bangkok",
});

const shortDateFormatter = new Intl.DateTimeFormat("th-TH", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Bangkok",
});

/**
 * Parse a backend decimal string safely into a display number.
 * Note: All authoritative financial math is executed on the backend with Python Decimal / MongoDB Decimal128.
 */
export function parseDecimalDisplay(value: DecimalString): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatThb(value: DecimalString): string {
  return thbFormatter.format(parseDecimalDisplay(value));
}

export function formatDecimal(value: DecimalString, fractionDigits = 2): string {
  return parseDecimalDisplay(value).toFixed(fractionDigits);
}

export function formatDateTime(iso: IsoDateString | null | undefined): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return dateTimeFormatter.format(date);
}

export function formatClockTime(iso: IsoDateString | null | undefined): string {
  if (!iso) {
    return "--:--:--";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return clockTimeFormatter.format(date);
}

export function formatShortTime(iso: IsoDateString | null | undefined): string {
  if (!iso) {
    return "--:--";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return shortTimeFormatter.format(date);
}

export function formatScheduleWindow(
  startIso: IsoDateString | null | undefined,
  endIso: IsoDateString | null | undefined
): string {
  if (!startIso || !endIso) {
    return "—";
  }
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${startIso} – ${endIso}`;
  }
  const startDate = shortDateFormatter.format(start);
  const endDate = shortDateFormatter.format(end);
  const startTime = shortTimeFormatter.format(start);
  const endTime = shortTimeFormatter.format(end);
  if (startDate === endDate) {
    return `${startDate} ${startTime}–${endTime} น.`;
  }
  return `${startDate} ${startTime} – ${endDate} ${endTime} น.`;
}

export function toLocalDateTimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function localDateTimeInputToIso(value: string): string | null {
  if (!value.trim()) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

export function formatDurationMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
