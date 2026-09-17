import { requiredDepositCents, type QuoteDepositTerms } from "../../supabase/functions/_shared/quote-deposit";

/**
 * THE QUOTE FIGURES A JOB PAGE SHOWS.
 *
 * QT-18. The job page read quotes.subtotal_cents and deposit_required_cents.
 * Both are plain columns that no app path writes (only the volume seed script
 * does), so a job made from a quote built in the app showed Subtotal $0.00 and
 * never showed its required deposit. They are derived here instead:
 *
 *   subtotal  the quote's non-optional lines, which the page already loads.
 *             Only a quote whose lines really loaded EMPTY falls back to the
 *             header amount_total. While the lines are loading, or when their
 *             read failed, it is null (a dash): amount_total includes tax and
 *             is net of any discount, so it must never stand in as a guess.
 *   deposit   the shared rule every other deposit reader uses
 *             (supabase/functions/_shared/quote-deposit.ts): capped at the
 *             quote total, none for any mode but "deposit". It does not depend
 *             on the lines.
 */

export interface JobQuoteLinesState {
  status: "loading" | "failed" | "loaded";
  count: number;
  nonOptionalSubtotalCents: number;
}

export interface JobQuoteTotals {
  /** Null while the quote's lines are loading or failed to load. */
  subtotalCents: number | null;
  /** Null hides both deposit rows. */
  requiredDepositCents: number | null;
  depositLabel: string | null;
  outstandingDepositCents: number | null;
}

export function jobQuoteTotals(
  quote: QuoteDepositTerms & { amount_total: number; deposit_paid_cents: number },
  lines: JobQuoteLinesState,
): JobQuoteTotals {
  const subtotalCents =
    lines.status !== "loaded" ? null : lines.count > 0 ? lines.nonOptionalSubtotalCents : quote.amount_total;

  const required = requiredDepositCents(quote);
  // A $0 quote's deposit is $0: hide the rows, as the page always has.
  const requiredCents = required !== null && required > 0 ? required : null;
  if (requiredCents === null) {
    return { subtotalCents, requiredDepositCents: null, depositLabel: null, outstandingDepositCents: null };
  }
  return {
    subtotalCents,
    requiredDepositCents: requiredCents,
    depositLabel:
      quote.deposit_type === "percent" && quote.deposit_value
        ? `Required deposit (${Number(quote.deposit_value)}%)`
        : "Required deposit",
    outstandingDepositCents: Math.max(0, requiredCents - (Number(quote.deposit_paid_cents) || 0)),
  };
}
