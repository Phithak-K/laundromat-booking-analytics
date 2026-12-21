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
