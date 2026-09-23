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
 * Collect Payment takes money two more ways, and neither intent carries
 * metadata.invoice_id. Both carry type "invoice_payment_batch" and the CRM
 * customer_id (the stripe-webhook PaymentIntent handler credits only an intent
 * that names an invoice, so neither is credited twice).
 *
 * - A payment link (Checkout) also carries the allocation list, the same
 *   alloc_0…alloc_n the webhook credits the session by (batch-allocations.ts).
 *   So it names the invoices it pays exactly: while it clears it refuses a
 *   charge on those invoices and on no others, and once it has succeeded it
 *   refuses on them until the webhook has booked it, like an intent that names
 *   the invoice. Its Stripe customer is the one Collect Payment resolves by the
 *   payer's email, or for a payer without one, a customer it stamps on the
 *   allocated invoices; auto_charge lists both.
 * - A saved method's off-session debit carries no allocations. A bank debit
 *   there answers "processing" exactly like auto_charge's, so while one is
 *   clearing for this invoice's customer it may be paying this invoice, and the
 *   charge is refused. That can hold up Charge ACH on the customer's other
 *   invoices for the few days the debit takes; a second debit of somebody's
 *   bank account is worse. Only a clearing debit refuses. Once it settles
 *   nothing credits it today and nothing says which invoices it paid, so
 *   refusing on it would block every invoice of the customer for thirty days
 *   with no way to clear the refusal. Crediting that debit, and collect_payment
 *   running this check itself, is IP-57.
 *
 * Fail closed. A scan cut short by the page cap answers "unknown", and a list or
 * ledger read that throws propagates, so the caller refuses the charge rather
 * than guessing.
 *
 * Its only import is batch-allocations.ts, which has none, so the Deno function
 * and src/test/edge-money/invoice-in-flight.test.ts load the same files.
 */

import { parseBatchAllocations } from "./batch-allocations.ts";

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
      /**
       * invoice: the intent's metadata names this invoice, by invoice_id or a
       * payment link's allocations. customer: a Collect Payment saved-method
       * debit for this invoice's customer that names no invoice (always
       * clearing).
       */
      matchedBy: "invoice" | "customer";
      intentId: string;
      cents: number;
      isAch: boolean;
      created: number;
    }
  | { kind: "unknown" };

function isClearing(intent: IntentSummary): boolean {
  return (IN_FLIGHT_INTENT_STATUSES as readonly string[]).includes(intent.status);
}

/**
 * What a Collect Payment link's allocation list gives this invoice, or null
 * when the intent is not such a batch or its list does not name the invoice.
 */
function allocatedCents(intent: IntentSummary, invoiceId: string): number | null {
  if (intent.metadata?.type !== "invoice_payment_batch") return null;
  const mine = parseBatchAllocations(intent.metadata).filter((a) => a.invoiceId === invoiceId);
  return mine.length > 0 ? mine.reduce((sum, a) => sum + a.cents, 0) : null;
}

/** The intent pays this invoice: its invoice_id, or a payment link's allocation list, says so. */
function namesInvoice(intent: IntentSummary, invoiceId: string): boolean {
  return intent.metadata?.invoice_id === invoiceId || allocatedCents(intent, invoiceId) !== null;
}

function isClearingFor(intent: IntentSummary, invoiceId: string): boolean {
  return isClearing(intent) && namesInvoice(intent, invoiceId);
}

/**
 * A Collect Payment saved-method debit for this CRM customer, still clearing.
 * The type is required: auto_charge's own intents carry customer_id too, and
 * one of those for another invoice names that invoice, so it says nothing about
 * this one. So is the absence of an allocation list: a payment link that has
 * one says exactly which invoices it pays, and isClearingFor matches it on
 * those.
 */
function isClearingBatchFor(intent: IntentSummary, crmCustomerId: string | null | undefined): boolean {
  return (
    typeof crmCustomerId === "string" &&
    crmCustomerId !== "" &&
    isClearing(intent) &&
    intent.metadata?.type === "invoice_payment_batch" &&
    intent.metadata?.customer_id === crmCustomerId &&
    parseBatchAllocations(intent.metadata).length === 0
  );
}

/** Succeeded intents for the invoice that the invoice's own stamp does not account for. */
function unstampedSucceeded(intents: IntentSummary[], invoiceId: string, stamp: string | null): IntentSummary[] {
  return intents.filter((i) => i.status === "succeeded" && namesInvoice(i, invoiceId) && i.id !== stamp);
}

function newest(intents: IntentSummary[]): IntentSummary {
  return intents.reduce((a, b) => (b.created > a.created ? b : a));
}

function inFlight(
  state: "clearing" | "unrecorded",
  matchedBy: "invoice" | "customer",
  intent: IntentSummary,
  invoiceId: string,
): InFlightDecision {
  // A payment link's share for this invoice is its allocation. Otherwise
  // base_amount_cents is what autopay credits (the balance, without the card
  // fee), and a saved-method batch's total across its invoices without the fee;
  // a portal intent carries no such key and its amount is the figure.
  const allocated = matchedBy === "invoice" ? allocatedCents(intent, invoiceId) : null;
  const base = Number(intent.metadata?.base_amount_cents);
  return {
    kind: "in_flight",
    state,
    matchedBy,
    intentId: intent.id,
    cents: allocated ?? (Number.isFinite(base) && base > 0 ? base : intent.amount),
    isAch: (intent.payment_method_types ?? []).includes("us_bank_account"),
    created: intent.created,
  };
}

/**
 * Of the intents that name this invoice (its id, or a payment link's
 * allocations), the newest one still clearing is reported; failing that, the
 * newest Collect Payment saved-method debit still clearing for the invoice's
 * customer; failing that, the newest succeeded intent for the
 * invoice that is neither its stamp nor in `recordedIntentIds` (the payments
 * ledger's answer). A clearing intent wins because its outcome is still open,
 * and one that names the invoice wins because it certainly pays it.
 *
 * `recordedIntentIds` null means the ledger was not read, so an unstamped
 * succeeded intent is "unknown". `complete` false means some intents were never
 * looked at, so no match is "unknown", never "clear".
 */
export function decideInFlightCharge(input: {
  invoiceId: string;
  /** invoices.customer_id, which a Collect Payment batch names instead of an invoice. */
  crmCustomerId: string | null | undefined;
  intents: IntentSummary[];
  complete: boolean;
  invoiceStampIntentId: string | null;
  recordedIntentIds: ReadonlySet<string> | null;
}): InFlightDecision {
  const clearing = input.intents.filter((i) => isClearingFor(i, input.invoiceId));
  if (clearing.length > 0) return inFlight("clearing", "invoice", newest(clearing), input.invoiceId);

  const batches = input.intents.filter((i) => isClearingBatchFor(i, input.crmCustomerId));
  if (batches.length > 0) return inFlight("clearing", "customer", newest(batches), input.invoiceId);

  const succeeded = unstampedSucceeded(input.intents, input.invoiceId, input.invoiceStampIntentId);
  if (succeeded.length > 0) {
    const recorded = input.recordedIntentIds;
    if (recorded === null) return { kind: "unknown" };
    const unrecorded = succeeded.filter((i) => !recorded.has(i.id));
    if (unrecorded.length > 0) return inFlight("unrecorded", "invoice", newest(unrecorded), input.invoiceId);
  }
  return input.complete ? { kind: "clear" } : { kind: "unknown" };
}

/**
 * Page through each Stripe customer's intents created since `createdGte` and
 * decide. Empty and repeated customer ids are listed once. The scan stops at
 * the first clearing intent that names this invoice, which refuses on its own.
 * A clearing batch does not stop it, so that a debit naming the invoice is still
 * the one reported, and neither does a succeeded match, because a clearing one
 * may still follow. A customer still `has_more` after `maxPages` makes the
 * answer "unknown" unless a match refuses.
 *
 * The payments ledger is read only when an unstamped succeeded intent for this
 * invoice turned up and no clearing batch did (a clearing batch refuses whatever
 * the ledger says), and then only about those intents, a hundred at a time.
 */
export async function scanForInFlightInvoicePayment(input: {
  invoiceId: string;
  /** invoices.customer_id, which a Collect Payment batch names instead of an invoice. */
  crmCustomerId: string | null | undefined;
  /**
   * Every Stripe customer an intent for this invoice or its customer can sit
   * on: the saved methods', invoices.stripe_customer_id, and the one Collect
   * Payment resolves by the payer's email.
   */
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
          crmCustomerId: input.crmCustomerId,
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

  if (seen.some((i) => isClearingBatchFor(i, input.crmCustomerId))) {
    return decideInFlightCharge({
      invoiceId: input.invoiceId,
      crmCustomerId: input.crmCustomerId,
      intents: seen,
      complete,
      invoiceStampIntentId: input.invoiceStampIntentId,
      recordedIntentIds: null,
    });
  }

  const toAsk = [...new Set(unstampedSucceeded(seen, input.invoiceId, input.invoiceStampIntentId).map((i) => i.id))];
  const recorded = new Set<string>();
  for (let at = 0; at < toAsk.length; at += LEDGER_READ_CHUNK) {
    for (const id of await input.readRecordedIntentIds(toAsk.slice(at, at + LEDGER_READ_CHUNK))) recorded.add(id);
  }
  return decideInFlightCharge({
    invoiceId: input.invoiceId,
    crmCustomerId: input.crmCustomerId,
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
  if (d.kind === "in_flight" && d.matchedBy === "customer") {
    // A Collect Payment debit. It may be paying this invoice, another of the
    // customer's, or several, and Stripe cannot say which.
    return {
      status: 409,
      code: "payment_in_flight",
      error:
        `A ${d.isAch ? "bank" : "card"} payment of ${dollars(d.cents)} for this customer is still clearing` +
        `${d.isAch ? "; bank payments usually take a few business days" : ""}. ` +
        `It was taken with Collect Payment and does not say which invoices it pays, so it may include ${ref}. ` +
        "Nothing was charged. Wait until it clears or fails before charging again.",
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
