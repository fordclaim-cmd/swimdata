/**
 * What a `checkout.session.*` event means for the MONEY.
 *
 * The reason this exists as its own module, with no imports at all, is that it
 * is the one decision in the checkout path that has to be provable. Everything
 * else in the handler is a database write; this is the judgement that decides
 * whether any of those writes should happen, and it can be executed and
 * asserted on directly (node --experimental-strip-types).
 *
 * ── The rule Stripe actually implements ──
 *
 * For an instantly-settling method (a card), `checkout.session.completed`
 * arrives with `payment_status: "paid"` and the money is real.
 *
 * For a DELAYED-NOTIFICATION method — us_bank_account (ACH), which
 * collect-deposit asks for by name at index.ts:226-230 (the office screen's own
 * "ACH bank payment" button) and which manage-invoices uses for invoices — the
 * SAME `checkout.session.completed` event arrives IMMEDIATELY, with
 * `payment_status: "unpaid"`. Nothing has left the customer's bank. Settlement
 * arrives days later as `checkout.session.async_payment_succeeded`, or never,
 * as `checkout.session.async_payment_failed`.
 *
 * Until this module existed the handler never read `session.payment_status`
 * (measured: the string appeared nowhere in supabase/functions), and neither
 * async event had a handler anywhere in the project. An ACH deposit taken
 * through the office was therefore booked as a PAID invoice and credited to
 * quotes.deposit_paid_cents the moment the customer clicked through — proven
 * live on the volume tenant against quote #294, which then read
 * `409 deposit_already_paid` to every route that asks — and nothing reversed it
 * when the bank rejected the debit.
 *
 * ── Deliberately conservative on the unknown ──
 *
 * Only a payment_status we positively observe to be "unpaid" changes the
 * outcome. A missing or unrecognised status settles, exactly as before, because
 * "we could not tell" must not become "we lost a card payment".
 */
export type CheckoutOutcome =
  /** The money is real. Credit it. */
  | "settle"
  /** Authorised but not settled — the bank has not moved anything yet. */
  | "in_flight"
  /** The bank returned it. Nothing was ever credited, so nothing is reversed. */
  | "failed";

export function checkoutOutcome(
  eventType: string,
  paymentStatus: string | null | undefined,
): CheckoutOutcome {
  if (eventType === "checkout.session.async_payment_succeeded") return "settle";
  if (eventType === "checkout.session.async_payment_failed") return "failed";
  // checkout.session.completed — and anything else routed here.
  return paymentStatus === "unpaid" ? "in_flight" : "settle";
}

/**
 * The customer-visible line for money that is authorised but not yet settled.
 *
 * Byte-identical to the line `payment_intent.processing` has been writing since
 * the last round, and produced by this one function for both, for two reasons:
 * the customer must not be told two different stories about one payment, and
 * the "have we already said this?" check in both handlers is a substring test
 * against the note — two spellings would append the same fact twice.
 */
export function inFlightPaymentNote(cents: number, isAch: boolean): string {
  return `Payment of $${(cents / 100).toFixed(2)} received and clearing${
    isAch ? " by bank transfer (typically 3-5 business days)" : ""
  }.`;
}

/**
 * The customer-visible line for money the bank sent back.
 *
 * It says "nothing has been applied" rather than describing a reversal because
 * nothing IS reversed: an in-flight payment is never credited in the first
 * place, so the balance the customer is looking at was correct all along.
 */
export function failedPaymentNote(cents: number, isAch: boolean): string {
  return `Payment of $${(cents / 100).toFixed(2)} did not complete${
    isAch ? " — the bank returned the transfer" : ""
  }. Nothing has been applied to this balance.`;
}
