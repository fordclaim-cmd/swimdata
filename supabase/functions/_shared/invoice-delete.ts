/**
 * WHETHER AN INVOICE MAY BE DELETED, AND WHETHER A CHARGE LEFT A DRAFT FREE TO BE ONE AGAIN.
 *
 * IP-04. manage-invoices' delete action refused only an invoice Stripe said was
 * paid. Every cash, check and recorded card payment lives on a local invoice
 * with no Stripe twin, so a sent, part-paid or paid invoice was hard-deleted,
 * its payments row was left with invoice_id null, and the record of what the
 * customer paid for was gone. The edit screen offered Delete on all of them.
 *
 * The two rules below live together because each is only safe with the other:
 *
 *   - A delete is safe only when no money is attached. That means a draft, with
 *     nothing paid and no payments row of any status. Anything else is voided,
 *     which keeps the record.
 *   - A draft stops being a draft the moment a Stripe object that can move its
 *     money exists. A Checkout session stays payable for up to 24 hours and an
 *     ACH debit answers "processing" for days, and neither writes anything to
 *     the invoice until it settles. A draft deleted in that window takes the
 *     customer's money with it: the webhook finds no invoice to credit. So
 *     manage-invoices issues the draft first, and puts it back only when the
 *     attempt provably moved nothing.
 *
 * No imports, like invoice-payable.ts, so the Deno function and the Vite edit
 * screen load the same file and src/test/edge-money/invoice-delete.test.ts can
 * test it directly. No money math: amount_paid is only compared with zero.
 */

export type InvoiceDeleteBlockerCode = "has_payments" | "not_draft";

export interface InvoiceDeleteBlocker {
  code: InvoiceDeleteBlockerCode;
  message: string;
}

export interface DeleteCandidate {
  status: string | null | undefined;
  amount_paid: number | null | undefined;
}

/** Statuses that only money moving against the invoice can produce. */
const MONEY_STATUSES: ReadonlySet<string> = new Set(["partial", "paid", "refunded", "partially_refunded"]);

const NOT_DRAFT_MESSAGES: Record<string, string> = {
  sent: "This invoice has already been sent or charged, so it can't be deleted. Void it instead so the record of what the customer was asked to pay is kept.",
  void: "This invoice is void. A voided invoice is kept as a record and can't be deleted.",
  bad_debt: "This invoice was written off as bad debt. That record is kept, so it can't be deleted.",
};

/**
 * Why this invoice can't be deleted, or null when it can.
 *
 * `paymentRows` is how many payments rows point at the invoice, whatever their
 * status: a failed or refunded attempt is still a ledger row that a delete
 * would leave pointing at nothing. Leaving it out means the caller could not
 * count them (the edit screen), so the answer is only a first pass; the server
 * always passes a count. Money is checked before status, so an invoice that has
 * both problems is told about the money.
 */
export function invoiceDeleteBlocker(invoice: DeleteCandidate, paymentRows?: number): InvoiceDeleteBlocker | null {
  const paid = Math.round(Number(invoice.amount_paid) || 0);
  const hasRows = typeof paymentRows === "number" && Number.isFinite(paymentRows) && paymentRows > 0;
  const status = invoice.status;
  if (paid !== 0 || hasRows || (typeof status === "string" && MONEY_STATUSES.has(status))) {
    return {
      code: "has_payments",
      message:
        "This invoice has payments recorded against it, so it can't be deleted. Deleting it would leave those payments attached to nothing. Refund the payments instead, or void it if it is not paid in full.",
    };
  }
  if (status !== "draft") {
    // A status this code does not know is refused, not guessed at.
    return {
      code: "not_draft",
      message: (typeof status === "string" && NOT_DRAFT_MESSAGES[status]) || "Only a draft invoice can be deleted.",
    };
  }
  return null;
}

export type ChargeAttemptKind = "off_session_payment_intent" | "checkout_session";

export interface ChargeAttemptOutcome {
  /** What the Stripe create threw, when it threw. */
  error?: unknown;
  /** The PaymentIntent's status, when the create returned. */
  status?: string | null;
}

/**
 * PaymentIntent statuses in which no money has started to move. Anything else,
 * including a status Stripe adds later, is treated as possibly moving money.
 */
const NOTHING_MOVED_STATUSES: ReadonlySet<string> = new Set([
  "requires_payment_method",
  "requires_action",
  "requires_confirmation",
  "canceled",
]);

function isDefinitiveDecline(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { type?: unknown; rawType?: unknown };
  return e.type === "StripeCardError" || e.rawType === "card_error";
}

/**
 * Whether a draft that was issued for this charge attempt can safely go back to
 * being a draft (and so become deletable again). True ONLY when no money can
 * move; every uncertain answer keeps the invoice issued.
 *
 *   - A Checkout session whose create threw was never handed to anyone. Even a
 *     timed-out create whose session does exist has a URL nobody holds. A
 *     session that was created is being returned, so it is payable.
 *   - An off-session PaymentIntent that threw goes back only on a card decline.
 *     A network error, a timeout or an API error may have charged anyway.
 *   - An off-session PaymentIntent that answered goes back only in a state
 *     where nothing started moving. "processing" is an ACH debit on its way.
 */
export function chargeAttemptLeftNoMoneyInFlight(kind: ChargeAttemptKind, outcome: ChargeAttemptOutcome): boolean {
  if (kind === "checkout_session") return outcome.error !== undefined;
  if ("error" in outcome) return isDefinitiveDecline(outcome.error);
  return typeof outcome.status === "string" && NOTHING_MOVED_STATUSES.has(outcome.status);
}
