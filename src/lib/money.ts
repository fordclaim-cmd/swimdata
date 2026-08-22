/**
 * Single source of truth for money handling.
 *
 * Rule: money is ALWAYS stored and passed around as integer cents.
 * Dollars only exist at the edges (what the user types, what we render).
 */

/** Convert a user-entered dollar value (string or number) into integer cents. */
export function toCents(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = typeof value === "number" ? value : parseFloat(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** Convert integer cents into a dollar number (for display / inputs). */
export function toDollars(cents: number | null | undefined): number {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return 0;
  return cents / 100;
}

/** Format integer cents as USD, e.g. 199900 -> "$1,999.00". */
export function formatCents(cents: number | null | undefined): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(toDollars(cents));
}

/** Format a dollar number as USD. Prefer formatCents when you already have cents. */
export function formatDollars(dollars: number | null | undefined): string {
  const n = Number.isFinite(dollars as number) ? (dollars as number) : 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

/** Safe numeric parse for non-money numeric inputs (quantities, percentages). */
export function toNumber(value: string | number | null | undefined, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : fallback;
}

export interface DocumentTotalsInput {
  /** Line item subtotal in cents. */
  subtotalCents: number;
  /** Flat discount in cents (applied before tax). */
  discountCents?: number;
  /** Tax rate as a percentage, e.g. 7 for 7%. */
  taxRate?: number;
  /** Deposit / prepayment already applied, in cents. */
  depositCents?: number;
}

export interface DocumentTotals {
  subtotalCents: number;
  discountCents: number;
  taxableCents: number;
  taxCents: number;
  totalCents: number;
  depositCents: number;
  balanceDueCents: number;
}

/**
 * Canonical totals math shared by quotes and invoices so the two can never drift.
 * Discount is applied to the subtotal first, tax is applied to the discounted
 * amount, and any deposit is subtracted from the final total.
 */
export function computeDocumentTotals({
  subtotalCents,
  discountCents = 0,
  taxRate = 0,
  depositCents = 0,
}: DocumentTotalsInput): DocumentTotals {
  const sub = Math.round(subtotalCents || 0);
  const discount = Math.max(0, Math.min(Math.round(discountCents || 0), Math.max(sub, 0)));
  const taxable = sub - discount;
  const rate = Number.isFinite(taxRate) ? taxRate : 0;
  const tax = rate > 0 ? Math.round(taxable * rate / 100) : 0;
  const total = taxable + tax;
  const deposit = Math.max(0, Math.round(depositCents || 0));
  return {
    subtotalCents: sub,
    discountCents: discount,
    taxableCents: taxable,
    taxCents: tax,
    totalCents: total,
    depositCents: deposit,
    balanceDueCents: Math.max(0, total - deposit),
  };
}

/** Resolve a configured deposit (percent or flat) against a total, in cents. */
export function resolveDepositCents(
  totalCents: number,
  mode: string | null | undefined,
  type: string | null | undefined,
  value: number | null | undefined,
): number {
  if (mode !== "deposit") return 0;
  const v = toNumber(value, 0);
  if (v <= 0) return 0;
  const cents = type === "flat" ? Math.round(v * 100) : Math.round((totalCents * v) / 100);
  return Math.max(0, Math.min(cents, Math.max(totalCents, 0)));
}