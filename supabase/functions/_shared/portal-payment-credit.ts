/**
 * THE CREDIT DECISION BEHIND client-portal's confirm_payment, AS A PURE FUNCTION.
 *
 * By the time confirm_payment runs, the homeowner's card has ALREADY been
 * charged: the browser confirmed the PaymentIntent, and this action's only job
 * is to write that fact onto the invoice. Two regressions on this path are
 * documented inline in client-portal/index.ts and were, until this module,
 * guarded by nothing any runner executed:
 *
 *   1. amount_paid was OVERWRITTEN rather than added to. A $680 invoice
 *      part-paid $200 in the office, then paid off in the portal with a $480
 *      intent, was recorded as $480 paid and marked "paid". $200 gone.
 *   2. The duplicate-credit guard read the payments ledger and, when that read
 *      FAILED, treated null as "not booked yet" -- so one page refresh inserted
 *      a second ledger row and credited the invoice twice.
 *   3. It never read the invoice's status (IP-01). A voided invoice paid from
 *      the link in an old email was credited and written back as "paid".
 *
 * stripe-webhook's payment_intent.succeeded credits the same intent. Whichever
 * of the two lands first stamps the invoice with it, and the other must stop
 * (IP-02). The ledger guard, the stamp
 * check and the arithmetic are ./intent-credit.ts, which the webhook and
 * manage-invoices auto_charge ask too, and that file's header states the one
 * ordering rule all three writers keep: the payments row goes in only after the
 * invoice credit has landed.
 *
 * Whether settled money may be applied to an invoice in a given status is NOT
 * decided here. It is decided in ./invoice-payable.ts, which the webhook asks
 * too, so the two writers of one payment cannot disagree about it. This module
 * only places that answer after the ledger guard: a hold never outranks
 * "not succeeded", "guard unreadable" or "already recorded".
 *
 * Everything the handler decides from (the intent's status, the base amount
 * the intent carried, the invoice's running totals, and what the ledger guard
 * said -- including "the guard could not be read") comes in here as plain
 * values, and what comes out is the write to make or the reason not to. The
 * handler performs the I/O; src/test/edge-money/portal-payment-credit.test.ts
 * pins the decision. Keep this file free of Deno and Supabase imports so that
 * test can import it directly. Its imports are siblings with no imports of
 * their own.
 */

import { decideIntentCredit, type IntentLedgerRow, type InvoiceCreditPatch } from "./intent-credit.ts";
import { settledPaymentDisposition } from "./invoice-payable.ts";

export interface PortalCreditInput {
  /** Stripe PaymentIntent.status. Only "succeeded" credits anything. */
  intentStatus: string;
  /** Number(intent.metadata.base_amount_cents), or null when absent/unparseable.
   *  The base is the INVOICE portion of the charge; a card surcharge collected on
   *  top is a processor fee and is never invoice credit. */
  baseAmountCents: number | null;
  /** intent.metadata.source. Required so every caller states it: a portal
   *  intent against a draft is held, an office charge against one is not. */
  intentSource: string | null;
  /** The PaymentIntent's id. confirm_payment always passes it: it is the stamp
   *  the credit writes, and how a credit the webhook already made is recognised.
   *  Optional only so the arithmetic can be asked without one. */
  intentId?: string;
  /** Number(intent.metadata.surcharge_cents): booked as the ledger row's fee, never as credit. */
  surchargeCents?: number;
  /** When the payment made the invoice whole, if it does. */
  nowIso?: string;
  invoice: {
    amount_due: number | null;
    amount_paid: number | null;
    status: string | null;
    stripe_payment_intent_id?: string | null;
  };
  /** What the payments-ledger guard found for this intent id: true = a row exists,
   *  false = none, null = THE READ FAILED. Null is not "false". */
  alreadyBooked: boolean | null;
}

export type PortalCreditDecision =
  | { kind: "not_succeeded"; intentStatus: string }
  | { kind: "guard_unreadable"; httpStatus: 503 }
  | { kind: "already_recorded" }
  | {
      kind: "hold";
      invoiceStatus: string;
      origin: "customer portal" | "office autopay charge";
      /** The base amount that settled and is NOT applied to the invoice. */
      heldCents: number;
    }
  | {
      kind: "credit";
      /** What to add to amount_paid (and to book as the ledger row). */
      creditCents: number;
      newPaidCents: number;
      fullyPaid: boolean;
      status: "paid" | "partial";
      /** What the UPDATE must still find on the row, or it matches nothing. */
      casFrom: { amount_due: number; amount_paid: number; stripe_payment_intent_id: string | null };
      /** The invoice UPDATE, stamp included. Write these fields; do not rebuild them. */
      invoicePatch: InvoiceCreditPatch;
      /** The payments row, inserted only once the UPDATE has matched a row. */
      ledger: IntentLedgerRow;
    };

export function decidePortalCredit(input: PortalCreditInput): PortalCreditDecision {
  if (input.intentStatus !== "succeeded") {
    return { kind: "not_succeeded", intentStatus: input.intentStatus };
  }

  const due = Math.max(0, Math.round(input.invoice.amount_due || 0));
  // The intent carries the base amount it was created with; fall back to the
  // invoice's face value only when it does not (an intent minted before the
  // metadata existed).
  const base = input.baseAmountCents != null && Number.isFinite(input.baseAmountCents) && input.baseAmountCents > 0
    ? Math.round(input.baseAmountCents)
    : due;

  // A guard that could not be read is not a guard that said "clear". 503 is
  // retryable, and the whole action is idempotent, so the browser retries once
  // the read works instead of crediting blind. A ledger row, or an invoice that
  // already carries this intent, means one of the two writers got here first.
  //
  // Without an intent id (no handler omits it) the stamp check cannot match,
  // and the patch carries no stamp and no paid_at.
  const decision = decideIntentCredit({
    intentId: input.intentId ?? null,
    baseCents: base,
    surchargeCents: input.surchargeCents ?? 0,
    // The surcharge is a processor fee here, never invoice credit.
    surchargeOnInvoice: false,
    nowIso: input.nowIso ?? null,
    invoice: {
      amount_due: input.invoice.amount_due,
      amount_paid: input.invoice.amount_paid,
      stripe_payment_intent_id: input.invoice.stripe_payment_intent_id ?? null,
    },
    ledgerBooked: input.alreadyBooked,
  });
  if (decision.kind === "guard_unreadable") return { kind: "guard_unreadable", httpStatus: 503 };
  // Whether or not the row still needs writing, this action does not write it:
  // the writer that credited the invoice books its own row, and the webhook
  // repairs a missing one.
  if (decision.kind === "already_recorded") return { kind: "already_recorded" };

  // The card has been charged either way. What is decided here is only whether
  // the invoice may carry it; a void invoice must not be written back as paid.
  const disposition = settledPaymentDisposition({ status: input.invoice.status, source: input.intentSource });
  if (disposition.kind === "hold") {
    return { kind: "hold", invoiceStatus: disposition.invoiceStatus, origin: disposition.origin, heldCents: base };
  }
  return {
    kind: "credit",
    creditCents: decision.creditCents,
    newPaidCents: decision.invoicePatch.amount_paid,
    fullyPaid: decision.fullyPaid,
    status: decision.invoicePatch.status,
    casFrom: decision.casFrom,
    invoicePatch: decision.invoicePatch,
    ledger: decision.ledger,
  };
}
