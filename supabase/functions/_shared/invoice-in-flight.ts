/**
 * IS A PAYMENT FOR THIS INVOICE STILL CLEARING, OR TAKEN BUT NOT YET RECORDED?
 *
 * IP-11. A saved bank account's off-session debit comes back "processing", and
 * stripe-webhook credits it when it settles, days later. Until then nothing on
 * the invoice moves: amount_paid, status and stripe_payment_intent_id stay as
 * they were (payment_intent.processing only appends a note), so the balance
 * still reads owed and Charge ACH is still offered. auto_charge's idempotency
 * key buckets on ten minutes. A second click the next day therefore debited the
 * customer's bank again for the full balance while the first debit was clearing.
 *
 * A payment that has SUCCEEDED but that nobody has recorded yet leaves the
 * balance owed in exactly the same way, and a charge then takes it twice. That
 * window is real: the seconds before the webhook or the portal's confirm_payment
 * lands; Stripe's retry window of about three days when the webhook throws,
 * which it does on purpose when a ledger read fails; and auto_charge's own
 * "succeeded but the invoice could not be updated" path. Every writer that
 * credits an invoice intent (the webhook, confirm_payment, auto_charge and the
 * held-payment path) books a payments row carrying stripe_payment_intent_id or
 * stamps invoices.stripe_payment_intent_id, which the webhook later repairs into
 * a row. So a succeeded intent that is neither booked nor the invoice's stamp
 * has not been recorded, and it refuses the charge too.
 *
 * auto_charge asks this module before it issues a draft or mints an intent. Two
 * writers put metadata.invoice_id on a PaymentIntent (see invoice-payable.ts):
 * auto_charge itself, on the saved method's Stripe customer, and the portal's
 * create_payment_intent, on invoices.stripe_customer_id. Listing both customers'
 * recent intents covers both. It LISTS rather than searches: a list read sees
 * an intent the moment it exists, and paymentIntents.search can lag, up to an
 * hour during incidents, which the ten-minute key does not cover.
 *
 * Fail closed. A scan cut short by the page cap answers "unknown", and a list or
 * ledger read that throws propagates, so the caller refuses the charge rather
 * than guessing.
 *
 * No imports, like the other _shared money modules, so the Deno function and
 * src/test/edge-money/invoice-in-flight.test.ts load the same file.
 */

/** How far back an intent can still be processing. ACH settles in days. */
export const IN_FLIGHT_LOOKBACK_SECONDS = 30 * 24 * 60 * 60;

/** Pages of 100 per customer before the scan gives up and answers unknown. */
export const IN_FLIGHT_MAX_PAGES = 5;

/**
 * Intent statuses where the customer's money is taken or held but not settled.
 * Nothing in supabase/functions sets capture_method today, so no intent reaches
 * requires_capture; if something ever does, a charge on top of money already
 * held is refused rather than taken a second time.
 */
export const IN_FLIGHT_INTENT_STATUSES = ["processing", "requires_capture"] as const;

/** How many intent ids one payments ledger read asks about. */
const LEDGER_READ_CHUNK = 100;

/** The fields of a Stripe.PaymentIntent this decision reads. */
export type IntentSummary = {
  id: string;
  status: string;
  amount: number;
  created: number;
  metadata?: Record<string, string> | null;
  payment_method_types?: string[] | null;
};

export type InFlightDecision =
  | { kind: "clear" }
  | {
      kind: "in_flight";
      /** clearing: processing or held. unrecorded: succeeded, not yet on the invoice. */
      state: "clearing" | "unrecorded";
      intentId: string;
      cents: number;
      isAch: boolean;
      created: number;
    }
  | { kind: "unknown" };

function isClearingFor(intent: IntentSummary, invoiceId: string): boolean {
  return (
    (IN_FLIGHT_INTENT_STATUSES as readonly string[]).includes(intent.status) && intent.metadata?.invoice_id === invoiceId
  );
}

/** Succeeded intents for the invoice that the invoice's own stamp does not account for. */
function unstampedSucceeded(intents: IntentSummary[], invoiceId: string, stamp: string | null): IntentSummary[] {
  return intents.filter((i) => i.status === "succeeded" && i.metadata?.invoice_id === invoiceId && i.id !== stamp);
}

function newest(intents: IntentSummary[]): IntentSummary {
  return intents.reduce((a, b) => (b.created > a.created ? b : a));
}

function inFlight(state: "clearing" | "unrecorded", intent: IntentSummary): InFlightDecision {
  // base_amount_cents is what autopay credits (the balance, without the card
  // fee); a portal intent carries no such key and its amount is the figure.
  const base = Number(intent.metadata?.base_amount_cents);
  return {
    kind: "in_flight",
    state,
    intentId: intent.id,
    cents: Number.isFinite(base) && base > 0 ? base : intent.amount,
    isAch: (intent.payment_method_types ?? []).includes("us_bank_account"),
    created: intent.created,
  };
}

/**
 * Of the intents carrying this invoice's id, the newest one still clearing is
 * reported; failing that, the newest succeeded one that is neither the invoice's
 * stamp nor in `recordedIntentIds` (the payments ledger's answer). A clearing
 * intent wins because its outcome is still open.
 *
 * `recordedIntentIds` null means the ledger was not read, so an unstamped
 * succeeded intent is "unknown". `complete` false means some intents were never
 * looked at, so no match is "unknown", never "clear".
 */
export function decideInFlightCharge(input: {
  invoiceId: string;
  intents: IntentSummary[];
  complete: boolean;
  invoiceStampIntentId: string | null;
  recordedIntentIds: ReadonlySet<string> | null;
}): InFlightDecision {
  const clearing = input.intents.filter((i) => isClearingFor(i, input.invoiceId));
  if (clearing.length > 0) return inFlight("clearing", newest(clearing));

  const succeeded = unstampedSucceeded(input.intents, input.invoiceId, input.invoiceStampIntentId);
  if (succeeded.length > 0) {
    const recorded = input.recordedIntentIds;
    if (recorded === null) return { kind: "unknown" };
    const unrecorded = succeeded.filter((i) => !recorded.has(i.id));
    if (unrecorded.length > 0) return inFlight("unrecorded", newest(unrecorded));
  }
  return input.complete ? { kind: "clear" } : { kind: "unknown" };
}

/**
 * Page through each Stripe customer's intents created since `createdGte` and
 * decide. Empty and repeated customer ids are listed once. The scan stops at
 * the first clearing match, which refuses on its own; a succeeded match does
 * not stop it, because a clearing one may still follow. A customer still
 * `has_more` after `maxPages` makes the answer "unknown" unless a match refuses.
 *
 * The payments ledger is read only when an unstamped succeeded intent for this
 * invoice turned up, and then only about those intents, a hundred at a time.
 */
export async function scanForInFlightInvoicePayment(input: {
  invoiceId: string;
  customerIds: Array<string | null | undefined>;
  createdGte: number;
  maxPages?: number;
  /** invoices.stripe_payment_intent_id: an intent already credited to this invoice. */
  invoiceStampIntentId: string | null;
  listPage: (
    customerId: string,
    startingAfter: string | undefined,
  ) => Promise<{ data: IntentSummary[]; has_more: boolean }>;
  /** Which of these intent ids the payments ledger has booked. Throws when the read fails. */
  readRecordedIntentIds: (intentIds: string[]) => Promise<string[]>;
}): Promise<InFlightDecision> {
  const maxPages = input.maxPages ?? IN_FLIGHT_MAX_PAGES;
  const customers = [...new Set(input.customerIds.filter((c): c is string => typeof c === "string" && c !== ""))];
  const seen: IntentSummary[] = [];
  let complete = true;
  for (const customer of customers) {
    let startingAfter: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= maxPages) {
        complete = false;
        break;
      }
      const res = await input.listPage(customer, startingAfter);
      seen.push(...res.data);
      if (res.data.some((i) => isClearingFor(i, input.invoiceId))) {
        // A clearing match refuses whatever the ledger says, so it is not read.
        return decideInFlightCharge({
          invoiceId: input.invoiceId,
          intents: seen,
          complete,
          invoiceStampIntentId: input.invoiceStampIntentId,
          recordedIntentIds: null,
        });
      }
      if (!res.has_more || res.data.length === 0) break;
      startingAfter = res.data[res.data.length - 1].id;
    }
  }

  const toAsk = [...new Set(unstampedSucceeded(seen, input.invoiceId, input.invoiceStampIntentId).map((i) => i.id))];
  const recorded = new Set<string>();
  for (let at = 0; at < toAsk.length; at += LEDGER_READ_CHUNK) {
    for (const id of await input.readRecordedIntentIds(toAsk.slice(at, at + LEDGER_READ_CHUNK))) recorded.add(id);
  }
  return decideInFlightCharge({
    invoiceId: input.invoiceId,
    intents: seen,
    complete,
    invoiceStampIntentId: input.invoiceStampIntentId,
    recordedIntentIds: recorded,
  });
}

/** Integer cents to "$1,234.56" with no float arithmetic. */
function dollars(cents: number): string {
  const c = Math.max(0, Math.round(cents || 0));
  const whole = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${whole}.${String(c % 100).padStart(2, "0")}`;
}

/** The 409 auto_charge answers instead of charging. */
export function inFlightChargeRefusal(
  d: Exclude<InFlightDecision, { kind: "clear" }>,
  invoiceNumber: string | number | null | undefined,
): { status: 409; code: "payment_in_flight" | "in_flight_check_incomplete"; error: string } {
  const ref = invoiceNumber != null && String(invoiceNumber) !== "" ? `invoice #${invoiceNumber}` : "this invoice";
  if (d.kind === "in_flight" && d.state === "unrecorded") {
    // The same code as a payment still clearing: to the office both mean a
    // payment for this invoice is already in progress, so do not charge again.
    return {
      status: 409,
      code: "payment_in_flight",
      error:
        `A ${d.isAch ? "bank" : "card"} payment of ${dollars(d.cents)} for ${ref} went through in Stripe ` +
        "but is not recorded on the invoice yet, so nothing was charged. It is normally recorded within minutes; " +
        "if the balance has not changed, reconcile that payment before charging again.",
    };
  }
  if (d.kind === "in_flight") {
    return {
      status: 409,
      code: "payment_in_flight",
      error:
        `A ${d.isAch ? "bank" : "card"} payment of ${dollars(d.cents)} for ${ref} is still clearing` +
        `${d.isAch ? "; bank payments usually take a few business days" : ""}. ` +
        "Nothing was charged. Wait until it clears or fails before charging again.",
    };
  }
  return {
    status: 409,
    code: "in_flight_check_incomplete",
    error:
      `Could not confirm that no earlier payment for ${ref} is still clearing, so nothing was charged. ` +
      "Check this customer's payments in Stripe before charging.",
  };
}
