/**
 * Pre-CRM historical baseline for the Monthly Revenue Forecast report.
 *
 * These counts come from the owner's records before every pool was loaded into
 * the CRM, so the live `locations` data undercounts anything before ~Jul 2026.
 * Each historical pool is valued at the standard $160/mo service fee.
 * Reporting only — nothing here is written to the database.
 */
export const HISTORICAL_MONTHLY_FEE_CENTS = 16000;

/** date (YYYY-MM-DD) -> active monthly pools on that date */
export const HISTORICAL_MONTHLY_ANCHORS: { date: string; count: number }[] = [
  { date: "2025-12-17", count: 138 },
  { date: "2026-01-17", count: 186 },
  { date: "2026-02-17", count: 176 },
  { date: "2026-03-17", count: 209 },
  { date: "2026-04-17", count: 220 },
  { date: "2026-05-17", count: 256 },
  { date: "2026-06-17", count: 303 },
  { date: "2026-07-17", count: 390 },
];

/** Active monthly pools as of a given date per the historical records (0 before the first anchor). */
export function historicalActiveCount(asOf: Date): number {
  const key = asOf.toISOString().slice(0, 10);
  let count = 0;
  for (const a of HISTORICAL_MONTHLY_ANCHORS) {
    if (a.date <= key) count = a.count;
    else break;
  }
  return count;
}

export function historicalActiveCents(asOf: Date): number {
  return historicalActiveCount(asOf) * HISTORICAL_MONTHLY_FEE_CENTS;
}
