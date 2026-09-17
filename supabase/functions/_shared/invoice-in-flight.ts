/**
 * IS A PAYMENT FOR THIS INVOICE STILL CLEARING?
 *
 * IP-11. A saved bank account's off-session debit comes back "processing", and
 * stripe-webhook credits it when it settles, days later. Until then nothing on
 * the invoice moves: amount_paid, status and stripe_payment_intent_id stay as
 * they were (payment_intent.processing only appends a note), so the balance
 * still reads owed and Charge ACH is still offered. auto_charge's idempotency
 * key buckets on ten minutes. A second click the next day therefore debited the
 * customer's bank again for the full balance while the first debit was clearing.
 *
 * auto_charge asks this module before it issues a draft or mints an intent. Two
 * writers put metadata.invoice_id on a PaymentIntent (see invoice-payable.ts):
 * auto_charge itself, on the saved method's Stripe customer, and the portal's
 * create_payment_intent, on invoices.stripe_customer_id. Listing both customers'
 * recent intents covers both. It LISTS rather than searches: a list read sees
 * an intent the moment it exists, and paymentIntents.search can lag, up to an
 * hour during incidents, which the ten-minute key does not cover.
 *
 * Fail closed. A scan cut short by the page cap answers "unknown", and a list
 * that throws propagates, so the caller refuses the charge rather than guessing.
 *
 * No imports, like the other _shared money modules, so the Deno function and
 * src/test/edge-money/invoice-in-flight.test.ts load the same file.
 */

/** How far back an intent can still be processing. ACH settles in days. */
export const IN_FLIGHT_LOOKBACK_SECONDS = 30 * 24 * 60 * 60;

/** Pages of 100 per customer before the scan gives up and answers unknown. */
export const IN_FLIGHT_MAX_PAGES = 5;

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
  | { kind: "in_flight"; intentId: string; cents: number; isAch: boolean; created: number }
  | { kind: "unknown" };

/**
 * An intent is in flight for the invoice when it is "processing" and carries
 * this invoice's id. The newest one is reported. `complete` false means some
 * intents were never looked at, so no match is "unknown", never "clear".
 */
export function decideInFlightCharge(input: {
  invoiceId: string;
  intents: IntentSummary[];
  complete: boolean;
}): InFlightDecision {
  const matches = input.intents.filter(
    (i) => i.status === "processing" && i.metadata?.invoice_id === input.invoiceId,
  );
  if (matches.length === 0) return input.complete ? { kind: "clear" } : { kind: "unknown" };
  const newest = matches.reduce((a, b) => (b.created > a.created ? b : a));
  // base_amount_cents is what autopay credits (the balance, without the card
  // fee); a portal intent carries no such key and its amount is the figure.
  const base = Number(newest.metadata?.base_amount_cents);
  return {
    kind: "in_flight",
    intentId: newest.id,
    cents: Number.isFinite(base) && base > 0 ? base : newest.amount,
    isAch: (newest.payment_method_types ?? []).includes("us_bank_account"),
    created: newest.created,
  };
}

/**
 * Page through each Stripe customer's intents created since `createdGte` and
 * decide. Empty and repeated customer ids are listed once. The scan stops at
 * the first in-flight match; a customer still `has_more` after `maxPages`
 * makes the answer "unknown" unless a match was found.
 */
export async function scanForInFlightInvoicePayment(input: {
  invoiceId: string;
  customerIds: Array<string | null | undefined>;
  createdGte: number;
  maxPages?: number;
  listPage: (
    customerId: string,
    startingAfter: string | undefined,
  ) => Promise<{ data: IntentSummary[]; has_more: boolean }>;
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
      if (decideInFlightCharge({ invoiceId: input.invoiceId, intents: res.data, complete: true }).kind === "in_flight") {
        return decideInFlightCharge({ invoiceId: input.invoiceId, intents: seen, complete });
      }
      if (!res.has_more || res.data.length === 0) break;
      startingAfter = res.data[res.data.length - 1].id;
    }
  }
  return decideInFlightCharge({ invoiceId: input.invoiceId, intents: seen, complete });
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
