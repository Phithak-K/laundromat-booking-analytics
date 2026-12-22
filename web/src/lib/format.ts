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
