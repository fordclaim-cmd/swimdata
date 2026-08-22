import { format as fnsFormat } from "date-fns";

/**
 * Parse a date-only value ("YYYY-MM-DD") as LOCAL time instead of UTC.
 *
 * `new Date("2026-08-03")` is parsed as UTC midnight, which renders as
 * Aug 2 for anyone west of UTC (e.g. Florida) — the "one day off" bug.
 * Anchoring at local noon keeps the calendar day stable regardless of
 * timezone or DST.
 */
export function parseDateOnly(value: string | Date | null | undefined): Date {
  if (value instanceof Date) return value;
  if (!value) return new Date(NaN);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  return new Date(value);
}

/** Format a date-only value without timezone shifting. */
export function formatDateOnly(
  value: string | Date | null | undefined,
  pattern = "MMM d, yyyy",
  fallback = "—"
): string {
  const d = parseDateOnly(value);
  return isNaN(d.getTime()) ? fallback : fnsFormat(d, pattern);
}

/** Convert a Date to a "YYYY-MM-DD" string using local calendar parts. */
export function toDateOnlyString(date: Date): string {
  return fnsFormat(date, "yyyy-MM-dd");
}
