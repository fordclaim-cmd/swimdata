/**
 * CREDITING AN INVOICE FROM A PAYMENTINTENT, DECIDED ONCE FOR EVERY WRITER.
 *
 * IP-02. Three writers credit the same invoice-bound PaymentIntent (one whose
 * metadata carries invoice_id), and each used to check only its own marker:
 *
 *   - manage-invoices auto_charge (the office's Charge Card) credited the
 *     invoice and never stamped invoices.stripe_payment_intent_id or wrote a
 *     payments row;
 *   - stripe-webhook payment_intent.succeeded looked only at that stamp;
 *   - client-portal confirm_payment looked only at the payments ledger.
 *
 * So every successful Charge Card was credited twice once the Connect webhook
 * arrived: a $680 invoice with $200 paid and $480 charged read $1,160 paid. The
 * portal and the webhook could do the same to each other in the gap between one
 * writer's invoice UPDATE and its payments INSERT, and a late webhook retry
 * could credit any intent whose stamp a later payment had overwritten.
 *
 * Every writer now asks decideIntentCredit, and takes the invoice UPDATE it
 * makes from the invoicePatch returned here instead of building its own. The
 * patch always carries the stamp, so the next writer sees this one.
 *
 * ── THE INVARIANT ──
 *
 * A payments row for an invoice-bound PaymentIntent (metadata.invoice_id) is
 * inserted only after that writer's invoice UPDATE has matched a row, or after
 * a re-read shows invoices.stripe_payment_intent_id already equals the intent.
 * A row is never written after a credit UPDATE that errored or matched nothing.
 *
 * The writers that must keep it: manage-invoices auto_charge, stripe-webhook
 * payment_intent.succeeded (md.invoice_id), and client-portal confirm_payment
 * (through portal-payment-credit.ts).
 *
 * It is what lets a ledger row outrank the stamp below. The stamp holds one
 * intent, the latest, so a later payment overwrites it; the ledger keeps every
 * intent. But the ledger can only mean "this was credited" if no row is ever
 * written for money that was not. Break the ordering and one transient DB error
 * becomes a payment that is never credited: its row answers "already recorded"
 * to every retry and to the webhook, and the invoice keeps its full balance.
 *
 * The one row that is deliberately written without a credit is a HELD payment
 * (invoice-payable.ts): invoice_id null, the invoice not open for payment. Its
 * row stopping a later credit is correct, because where held money goes is the
 * office's decision.
 *
 * No imports, like invoice-payable.ts, so the Deno functions load it and
 * src/test/edge-money/intent-credit.test.ts tests it directly.
 * ledger-writers-wired.test.ts holds the three handlers to calling it and to
 * the ordering above. Integer cents throughout.
 */

export interface IntentLedgerRow {
  /** What the customer was charged: the base plus any surcharge. */
  amount_cents: number;
  /** The invoice's share. */
  net_cents: number;
  /** The card surcharge. */
  fee_cents: number;
  stripe_payment_intent_id: string;
}

export interface InvoiceCreditPatch {
  status: "paid" | "partial";
  amount_due: number;
  amount_paid: number;
  /** When the money made the invoice whole; null while it is still partial. */
  paid_at: string | null;
  stripe_payment_intent_id: string;
}

export interface IntentCreditInput {
  /** Every handler passes the intent. Null only when portal-payment-credit.ts is asked without one: no stamp check, no stamp. */
  intentId: string | null;
  /** The invoice portion of the charge (metadata.base_amount_cents). */
  baseCents: number;
  /** The card surcharge collected on top (metadata.surcharge_cents). */
  surchargeCents: number;
  /**
   * Whether the surcharge is booked onto the invoice as a fee line, raising
   * amount_due as well as amount_paid. True for auto_charge (it sends
   * metadata.fee_on_invoice "1"). False for the portal, where the surcharge is a
   * processor fee and never invoice credit.
   */
  surchargeOnInvoice: boolean;
  nowIso: string;
  invoice: {
    amount_due: number | null;
    amount_paid: number | null;
    stripe_payment_intent_id: string | null;
  };
  /** Whether the payments ledger holds this intent: true, false, or null when THE READ FAILED. */
  ledgerBooked: boolean | null;
}

export type IntentCreditDecision =
  | { kind: "guard_unreadable" }
  | { kind: "already_recorded"; writeLedgerRow: false }
  | {
      /** The stamp says this intent credited the invoice, but its ledger row is missing: repair the row, credit nothing. */
      kind: "already_recorded";
      writeLedgerRow: true;
      ledger: IntentLedgerRow;
    }
  | {
      kind: "credit";
      /** Added to amount_paid for the invoice itself; the fee, if booked, comes on top. */
      creditCents: number;
      fullyPaid: boolean;
      /** The fee line to insert once the credit has landed; 0 means none. */
      feeLineCents: number;
      /** The values the UPDATE must still find, or it matches nothing. */
      casFrom: { amount_due: number; amount_paid: number; stripe_payment_intent_id: string | null };
      invoicePatch: InvoiceCreditPatch;
      ledger: IntentLedgerRow;
    };

const cents = (n: number | null | undefined): number => {
  const v = Math.round(Number(n) || 0);
  return v > 0 ? v : 0;
};

export function intentLedgerRow(input: { intentId: string; baseCents: number; surchargeCents: number }): IntentLedgerRow {
  const base = cents(input.baseCents);
  const fee = cents(input.surchargeCents);
  return {
    amount_cents: base + fee,
    net_cents: base,
    fee_cents: fee,
    stripe_payment_intent_id: input.intentId,
  };
}

export function decideIntentCredit(input: IntentCreditInput): IntentCreditDecision {
  // A guard that could not be read is not a guard that said "clear".
  if (input.ledgerBooked === null) return { kind: "guard_unreadable" };
  // The ledger outranks the stamp. See THE INVARIANT above for why that is safe.
  if (input.ledgerBooked) return { kind: "already_recorded", writeLedgerRow: false };

  const base = cents(input.baseCents);
  const surcharge = cents(input.surchargeCents);
  const ledger = intentLedgerRow({ intentId: input.intentId, baseCents: base, surchargeCents: surcharge });

  // Credited by this intent, and the writer that did it has not booked the row
  // yet, or died before it could.
  if (input.intentId && input.invoice.stripe_payment_intent_id === input.intentId) {
    return { kind: "already_recorded", writeLedgerRow: true, ledger };
  }

  const due = cents(input.invoice.amount_due);
  const paid = cents(input.invoice.amount_paid);
  const fee = input.surchargeOnInvoice ? surcharge : 0;
  // ADD. Never assign.
  const newDue = due + fee;
  const newPaid = paid + base + fee;
  const fullyPaid = newPaid >= newDue;
  return {
    kind: "credit",
    creditCents: base,
    fullyPaid,
    feeLineCents: fee,
    casFrom: { amount_due: due, amount_paid: paid, stripe_payment_intent_id: input.invoice.stripe_payment_intent_id ?? null },
    invoicePatch: {
      status: fullyPaid ? "paid" : "partial",
      amount_due: newDue,
      amount_paid: newPaid,
      paid_at: fullyPaid ? input.nowIso : null,
      stripe_payment_intent_id: input.intentId,
    },
    ledger,
  };
}
