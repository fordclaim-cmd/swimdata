/**
 * WHETHER A PAID DEPOSIT APPROVES ITS QUOTE (QT-09).
 *
 * Three writers settle a quote deposit paid online: stripe-webhook's
 * checkout.session.completed and payment_intent.succeeded branches, and
 * client-portal's confirm_deposit_payment. Only the checkout branch ever
 * approved the quote, and only while it was still `sent`. Opening the quote in
 * the portal moves it to `viewed`, so the homeowner who read the quote and then
 * paid, which is nearly everyone, was never approved. That branch also compared
 * THIS payment with the whole deposit, so a deposit finished by a second,
 * partial payment never approved either.
 *
 * The question asked here is "is the deposit paid?", answered from the quote's
 * own ledger (quotes.deposit_paid_cents) AFTER the writer credited it. That is
 * what lets a redelivery or the second of two writers ask again without
 * counting one payment twice.
 *
 * Its one import is quote-deposit.ts, which has none, so src/test/edge-money/
 * can still test it directly. The writer that reads and updates the quote is
 * quote-deposit-approval.ts.
 */

import { requiredDepositCents } from "./quote-deposit.ts";

/**
 * The statuses a paid deposit approves. A paid deposit is the customer's yes.
 * `draft` was never sent to anyone, and approved, converted, declined and
 * expired are decisions a payment must not overwrite. QT-17's approve_quote
 * should use this same list.
 */
export const DEPOSIT_APPROVES_FROM = ["sent", "viewed"] as const;

export interface DepositApprovalQuote {
  status: string | null;
  amount_total: number | null;
  deposit_mode: string | null;
  deposit_type: string | null;
  deposit_value: number | string | null;
  deposit_paid_cents: number | null;
}

/**
 * What the quote asks for, in cents. collect-deposit's own rule: a configured
 * deposit is a percent of the total or a flat dollar figure, and with no
 * deposit configured the office collects the whole quote.
 */
export function depositRequiredCents(
  q: Pick<DepositApprovalQuote, "amount_total" | "deposit_mode" | "deposit_type" | "deposit_value">,
): number {
  // QT-06: a configured deposit is never more than the quote total, the same
  // rule every other deposit reader uses. Uncapped, a deposit typed above the
  // total could never be covered by what the homeowner is asked to pay, so the
  // quote would never approve.
  return requiredDepositCents(q) ?? (Number(q.amount_total) || 0);
}

/** True when the quote is still awaiting an answer and its ledger covers the deposit. */
export function depositApprovesQuote(q: DepositApprovalQuote): boolean {
  if (typeof q.status !== "string" || !(DEPOSIT_APPROVES_FROM as readonly string[]).includes(q.status)) {
    return false;
  }
  const requiredCents = depositRequiredCents(q);
  if (requiredCents <= 0) return false;
  return (Number(q.deposit_paid_cents) || 0) >= requiredCents;
}
