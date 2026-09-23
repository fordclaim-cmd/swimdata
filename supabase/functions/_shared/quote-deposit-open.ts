/**
 * WHETHER A DEPOSIT MAY STILL BE TAKEN ON A QUOTE (QT-02).
 *
 * The deposit routes judged money only: required - paid - held. None of them
 * read the quote's status. The portal asked Stripe for a deposit intent the
 * moment a quote with a deposit outstanding loaded, so a homeowner who had
 * DECLINED the quote was shown "Deposit due" with a live pay form, and
 * collect-deposit recorded a paid deposit against a declined or archived quote
 * for the office, both through the manual record and through Checkout.
 *
 * The two sides are deliberately different, and that is a product decision:
 *
 *   - The PORTAL offers a deposit only on a quote that is sent, viewed or
 *     approved. A draft is hidden, as the rest of the portal treats drafts.
 *     Converted is CLOSED: once the quote is a job, the job's invoice is where
 *     the money is billed. InvoiceCreate credits the quote's deposit only when
 *     the job's invoice is prefilled, so a deposit a homeowner paid after that
 *     invoice existed would be credited by no invoice at all.
 *   - The OFFICE refuses declined and expired (shown as "Archived") quotes, and
 *     says how to go ahead: mark the quote Approved first. Draft stays
 *     collectable, for a deposit taken in person before the quote is sent, and
 *     so does converted, but only while the job has no live invoice (below).
 *
 * And one rule both sides share. A deposit is credited only by an invoice
 * created after it: InvoiceCreate's prefill reads quotes.deposit_paid_cents when
 * it builds the job's invoice (src/lib/job-invoice-money.ts). Once any job made
 * from the quote has an invoice that is not void, a new deposit becomes its own
 * paid "Deposit for Quote" invoice and reduces nothing, so the homeowner pays
 * that money twice. Status cannot tell: JobCreate gives an approved or sent quote
 * a job without converting it. So the portal and the office both refuse a
 * deposit once the quote's job is invoiced, and the remedy is to collect on the
 * job's invoice. depositBilledOnJobInvoice uses the same billed-or-not test as
 * the prefill, and quote-deposit-open.test.ts pins that the two agree.
 *
 * It sits under supabase/functions/_shared/ with no Deno or npm imports (only
 * ./invoice-payable.ts, for the intent list's shared cap and types), so the
 * Deno functions and the Vite pages load the same file, and
 * src/test/edge-money/quote-deposit-open.test.ts tests it directly.
 * quote-deposit-open-wiring.test.ts holds the callers to asking it.
 */

import {
  PORTAL_IN_FLIGHT_LIST_CAP,
  PORTAL_OPEN_INTENT_STATUSES,
  type PortalInFlightIntent,
} from "./invoice-payable.ts";

export type PortalQuoteDepositStanding =
  | { kind: "hidden" }
  | { kind: "open" }
  | { kind: "closed"; status: string };

/** The quote statuses a homeowner may pay a deposit on. */
const PORTAL_DEPOSIT_OPEN_STATUSES = ["sent", "viewed", "approved"];

/** Whether the portal may offer, or mint an intent for, this quote's deposit. Unknown statuses are closed. */
export function portalQuoteDepositStanding(status: string | null | undefined): PortalQuoteDepositStanding {
  if (status === "draft") return { kind: "hidden" };
  if (typeof status === "string" && PORTAL_DEPOSIT_OPEN_STATUSES.includes(status)) return { kind: "open" };
  return { kind: "closed", status: typeof status === "string" && status ? status : "unknown" };
}

export interface OfficeDepositRefusal {
  code: "quote_not_collectable";
  quote_status: string;
  error: string;
}

/** The quote statuses the office may take a deposit on. */
const OFFICE_DEPOSIT_OPEN_STATUSES = ["draft", "sent", "viewed", "approved", "converted"];

/**
 * Null when the office may take a deposit on a quote with this status, else the
 * refusal collect-deposit answers with. A status that could not be read is
 * refused: it means a select lost the column, and refusing is loud where taking
 * money would be silent.
 */
export function officeDepositRefusal(status: string | null | undefined): OfficeDepositRefusal | null {
  if (typeof status === "string" && OFFICE_DEPOSIT_OPEN_STATUSES.includes(status)) return null;
  if (status === "declined") {
    return {
      code: "quote_not_collectable",
      quote_status: status,
      error: "This quote was declined, so a deposit can't be taken on it. If the customer wants to go ahead, mark it Approved first.",
    };
  }
  if (status === "expired") {
    return {
      code: "quote_not_collectable",
      quote_status: status,
      error: "This quote is archived, so a deposit can't be taken on it. Mark it Approved first if the customer wants to go ahead.",
    };
  }
  return {
    code: "quote_not_collectable",
    quote_status: typeof status === "string" && status ? status : "unknown",
    error: "This quote's status could not be read; no deposit was taken.",
  };
}

/**
 * Whether a job made from the quote has already billed its work: any invoice on
 * those jobs that is not void, paid or not. A void invoice billed nothing, so
 * its replacement will carry the deposit. A status that could not be read counts
 * as billed, because refusing a deposit is loud where a double bill is silent.
 */
export function depositBilledOnJobInvoice(jobInvoiceStatuses: ReadonlyArray<string | null | undefined>): boolean {
  return jobInvoiceStatuses.some((status) => status !== "void");
}

export interface OfficeJobInvoicedRefusal {
  code: "quote_job_invoiced";
  quote_status: string;
  error: string;
}

/** What collect-deposit answers when the quote's job has already been invoiced. */
export function officeJobInvoicedRefusal(status: string | null | undefined): OfficeJobInvoicedRefusal {
  return {
    code: "quote_job_invoiced",
    quote_status: typeof status === "string" && status ? status : "unknown",
    error: "This quote's job has already been invoiced, so a deposit taken here would not come off that invoice. Collect the payment on the job's invoice instead.",
  };
}

export type PortalDepositPanel = "none" | "received" | "in_flight" | "closed" | "pay";

/**
 * What the portal quote page's deposit panel shows, from get_quote's figures and
 * the quote's status. The order is the point:
 *
 *   1. no deposit asked for: nothing about a deposit;
 *   2. settled money covers it: received, whatever became of the quote since;
 *   3. a bank payment covers the rest: clearing, never "received", because the
 *      bank can still return it (IP-07);
 *   4. the quote is not open: closed, however much is outstanding;
 *   5. something is outstanding: pay.
 */
export function portalDepositPanel(input: {
  requiredCents: number;
  paidCents: number;
  inFlightCents: number;
  remainingCents: number;
  status: string | null | undefined;
}): PortalDepositPanel {
  if (!(input.requiredCents > 0)) return "none";
  if (input.paidCents >= input.requiredCents) return "received";
  if (input.remainingCents <= 0 && input.inFlightCents > 0) return "in_flight";
  if (portalQuoteDepositStanding(input.status).kind !== "open") return "closed";
  if (input.remainingCents > 0) return "pay";
  return "received";
}

/** Whether this intent is a deposit for this one quote, from whichever route minted it. */
function depositForQuote(intent: PortalInFlightIntent, quoteId: string): boolean {
  const md = intent.metadata ?? {};
  return md.quote_id === quoteId && md.type === "quote_deposit";
}

/**
 * The succeeded deposit intents for this quote whose ledger rows a decline has
 * to look for, each once. One with no id cannot have a row.
 */
export function portalDepositSucceededIntentIds(quoteId: string, intents: ReadonlyArray<PortalInFlightIntent>): string[] {
  const ids = new Set<string>();
  for (const intent of intents) {
    if (intent.status !== "succeeded" || !depositForQuote(intent, quoteId)) continue;
    if (typeof intent.id === "string" && intent.id !== "") ids.add(intent.id);
  }
  return [...ids];
}

/**
 * Whether the intent a keyed deposit mint handed back must be minted again
 * (QT-02 review).
 *
 * The deposit key is a hash of the intent's params, and none of them change
 * when a declined quote goes back to sent, so for a day Stripe replays the
 * first answer for that key. decline_quote cancels the quote's open deposit
 * forms, so that answer can be a cancelled intent, whose form can never be
 * confirmed. Only cancelled is re-minted: an open intent still works, and a
 * succeeded or processing one is money that moved, which a second form would
 * charge again.
 */
export function depositReplayNeedsRemint(status: string | null | undefined): boolean {
  return status === "canceled";
}

/**
 * What the portal's decline has to do about deposit intents still on Stripe
 * (QT-02 review), or null when the list was cut short and cannot be trusted.
 *
 * A deposit intent minted while the quote was sent, viewed or approved keeps a
 * live client_secret, because a PaymentIntent never expires, and
 * stripe.confirmPayment goes straight to Stripe. So a pay form left open in
 * another tab, or opened before the decline, could still pay the deposit, and
 * confirm_deposit_payment and the webhook would then record it on a DECLINED
 * quote, which is what QT-02 exists to prevent.
 *
 *   - blocked: a deposit for the quote is processing, or has succeeded and no
 *     deposit invoice carries its id yet. Money is moving, so the decline is
 *     refused as a deposit on file is. A booked succeeded intent is left to the
 *     ledger read (readPortalQuoteDeposit), which knows about refunds: an
 *     intent stays "succeeded" after a refund, and counting it here would block
 *     the decline for ever.
 *   - toCancel: the open portal deposit forms for the quote, cancelled before
 *     the decline is written. Only the portal's own: an office Checkout intent
 *     belongs to its session and cannot be cancelled directly.
 */
export function portalDepositIntentsOnDecline(
  quoteId: string,
  intents: ReadonlyArray<PortalInFlightIntent>,
  bookedIntentIds: ReadonlySet<string>,
): { blocked: boolean; toCancel: string[] } | null {
  if (intents.length > PORTAL_IN_FLIGHT_LIST_CAP) return null;
  let blocked = false;
  const toCancel = new Set<string>();
  for (const intent of intents) {
    if (!depositForQuote(intent, quoteId)) continue;
    const id = typeof intent.id === "string" ? intent.id : "";
    if (intent.status === "processing") {
      blocked = true;
    } else if (intent.status === "succeeded") {
      if (id === "" || !bookedIntentIds.has(id)) blocked = true;
    } else if (
      typeof intent.status === "string" &&
      (PORTAL_OPEN_INTENT_STATUSES as readonly string[]).includes(intent.status) &&
      intent.metadata?.source === "client_portal_deposit" &&
      id !== ""
    ) {
      toCancel.add(id);
    }
  }
  return { blocked, toCancel: [...toCancel] };
}
