// Public client portal API — token-authenticated, no login required.
// One token per customer (table: client_portal_tokens) grants read access
// to that customer's invoices/quotes/appointments/requests and limited
// write access (submit request, refer friend, pay invoice, approve or decline a
// quote, save a payment method).
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";
import {
  type DepositInvoiceRow,
  judgeDepositCapture,
  overCaptureNote,
  reconcileDepositPaid,
} from "../_shared/deposit-reconciliation.ts";
import { decidePortalCredit } from "../_shared/portal-payment-credit.ts";
import {
  heldPaymentNotice,
  PORTAL_IN_FLIGHT_LIST_CAP,
  portalBankPaymentOptions,
  portalChargeableCents,
  portalHostedInvoiceInFlightCents,
  portalInFlightListCreatedGte,
  portalInvoiceInFlightCents,
  portalInvoiceStanding,
  portalPaymentMethods,
  portalReplayedIntentUnusable,
  portalStaleIntentsToCancel,
  portalSucceededIntentIdsToCheck,
  stripeInvoiceIdIsHosted,
  stripeResourceMissing,
  stripeRefusedPaymentMethodType,
} from "../_shared/invoice-payable.ts";
// What a quote's deposit asks for, never more than the quote total. The one
// rule every deposit reader uses (QT-06); do not reintroduce a local copy.
import { requiredDepositCents } from "../_shared/quote-deposit.ts";
import { sendPaymentEmails } from "../_shared/payment-emails.ts";
import { approveQuoteForPaidDeposit } from "../_shared/quote-deposit-approval.ts";
import {
  depositBilledOnJobInvoice,
  depositReplayNeedsRemint,
  portalDepositIntentsOnDecline,
  portalDepositSucceededIntentIds,
  portalQuoteDepositStanding,
} from "../_shared/quote-deposit-open.ts";
import { portalQuoteAnswer, portalQuoteDepositOnFile, portalQuoteHidden } from "../_shared/portal-quote-answer.ts";
import {
  PORTAL_SAVABLE_METHOD_TYPES,
  paymentIntentSaveDecision,
  savedMethodRecordable,
  walletSetupIntentDecision,
} from "../_shared/portal-saved-method.ts";
import {
  DEPOSIT_DESCRIPTION_PREFILTER,
  depositDescriptionMatcher,
} from "../_shared/deposit-matcher.ts";
import {
  clientIp,
  enforceRateLimits,
  rateLimitedResponse,
} from "../_shared/rate-limit.ts";
import { portalRateLimitRules } from "../_shared/portal-rate-limits.ts";
import { PORTAL_REQUEST_WORK_ORDER_TYPE } from "../_shared/work-order-types.ts";
import {
  PORTAL_STRIPE_CUSTOMER_OWNER_KEY,
  PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP,
  portalDepositStripeCustomer,
  portalOwnedStripeCustomerIds,
  portalReferencedIdsToRetrieve,
  type PortalStripeCustomerCandidate,
} from "../_shared/portal-stripe-customer.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// No module-level Stripe client any more. This portal is public and serves
// EVERY tenant's customers, so a single shared client would have charged all of
// them into the platform account. The client is now resolved per request from
// the customer's own company -- see getStripe() inside the handler.

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * "Does this invoice description record a deposit against THIS quote?" lives in
 * ../_shared/deposit-matcher.ts now, imported above alongside the PostgREST
 * prefilter that narrows the read before it decides.
 *
 * This file used to look for its OWN format only -- an ILIKE of
 * `%Deposit for Quote%<idPrefix>%`. A deposit the Stripe webhook recorded
 * carries the quote NUMBER and no id prefix, so it was invisible here: the
 * homeowner who had already paid was shown the full deposit outstanding and
 * could be charged it a second time. The quotes.deposit_paid_cents ledger is
 * supposed to catch that, but its credit can fail SILENTLY -- a PostgREST
 * UPDATE whose filters match no row reports success -- so this is the belt to
 * that braces.
 *
 * The fix after that was a hand-copied matcher here, a second in
 * collect-deposit and a third in the office screen, with nothing asserting the
 * three agreed. They are now ONE module that all four deposit routes import.
 * Do not reintroduce a local copy: the whole defence against double-collection
 * is that every route reads every other route's spelling.
 */

/**
 * How many cents of this quote's deposit are DEBITED BUT NOT SETTLED.
 *
 * The two records every guard in this file already reads —
 * quotes.deposit_paid_cents and the sum of amount_paid over the matching
 * deposit invoices — only come into existence once the money has LANDED. ACH
 * puts days between the customer's bank being debited and that happening, and
 * during that window both records read zero. So a homeowner who had just paid
 * their deposit by bank transfer could refresh the portal and be charged it
 * again, and the office could take it a third time from the other side.
 *
 * public.quote_deposit_holds is the missing third term, and
 * quote_deposit_hold_cents() is the ONLY implementation of "which holds still
 * count" (status pending, not yet expired) in the project. collect-deposit and
 * the office screen call the same function. That is on purpose: this codebase
 * already carries depositDescriptionMatcher in three hand-copied versions with
 * nothing asserting they agree, and the in-flight rule is not going to become
 * the fourth.
 *
 * Returns null when the read FAILED. A failed read must never be flattened to
 * 0 here: 0 means "nothing is clearing", which is exactly the answer that lets
 * the deposit be charged a second time.
 */
async function depositHoldCents(quoteId: string, companyId: string): Promise<number | null> {
  // p_company_id is passed explicitly because this function runs under the
  // SERVICE ROLE, which bypasses RLS entirely — the fence has to be written on
  // the call, not assumed from the session.
  const { data, error } = await supabase.rpc("quote_deposit_hold_cents", {
    p_quote_id: quoteId,
    p_company_id: companyId,
  });
  if (error) {
    console.error("[client-portal] in-flight deposit read failed", { companyId, quoteId, error });
    return null;
  }
  return Number(data) || 0;
}

/**
 * What is paid and what is clearing on one quote's deposit: the deposit invoices
 * in any route's description format, reconciled against
 * quotes.deposit_paid_cents, and the holds.
 *
 * get_quote shows these figures, and decline_quote refuses a decline while any
 * of that money is on the quote (QT-08). They share this one read so the two
 * cannot come to disagree, which is the lesson depositDescriptionMatcher already
 * taught this file: a copy that drifted is a copy that answers differently.
 *
 * Returns null when any read FAILED, and each caller refuses rather than treat
 * that as nothing paid: a zero here would show a homeowner who has paid that
 * the deposit is still owed, or let a quote with their money on it be declined.
 */
async function readPortalQuoteDeposit(
  quote: { id: string; quote_number: unknown; deposit_paid_cents: unknown },
  scope: { companyId: string; customerId: string },
): Promise<{ reconciled: ReturnType<typeof reconcileDepositPaid>; heldCents: number } | null> {
  // Every deposit invoice this customer has, in ANY of the three routes'
  // description formats; depositDescriptionMatcher decides which belong to
  // this quote. company_id is explicit because this runs service-role with
  // RLS off, exactly as the other reads in this file do.
  const matchesThisQuote = depositDescriptionMatcher(quote.id, quote.quote_number);
  const { data: depInv, error: depInvErr } = await supabase
    .from("invoices")
    .select("id, amount_paid, status, description")
    .eq("company_id", scope.companyId)
    .eq("customer_id", scope.customerId)
    .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
  if (depInvErr) {
    console.error("[client-portal] deposit-paid lookup failed", {
      companyId: scope.companyId, customerId: scope.customerId, quoteId: quote.id, error: depInvErr,
    });
    return null;
  }
  // Two independent records of the same fact: the deposit invoices and
  // quotes.deposit_paid_cents, which is what QuoteDetail, JobDetail and
  // InvoiceCreate treat as authoritative. Either one can be missing on its own,
  // so the larger counts, except when a matched invoice records a refund: the
  // ledger is never decremented, so it would keep saying paid after the money
  // went back (quote #900101). reconcileDepositPaid() makes that call.
  const reconciled = reconcileDepositPaid(
    quote.deposit_paid_cents,
    (depInv || []).filter((i: { description: string | null }) => matchesThisQuote(i.description)) as DepositInvoiceRow[],
  );
  // What is DEBITED BUT NOT SETTLED: an ACH deposit that is clearing.
  const heldCents = await depositHoldCents(quote.id, scope.companyId);
  if (heldCents === null) {
    console.error("[client-portal] deposit hold lookup failed", {
      companyId: scope.companyId, customerId: scope.customerId, quoteId: quote.id,
    });
    return null;
  }
  return { reconciled, heldCents };
}

/**
 * ── AN IDEMPOTENCY KEY THAT IS A FUNCTION OF WHAT IT GUARDS ──
 *
 * Stripe's contract for an Idempotency-Key is one-directional: the SAME key
 * with the SAME params replays the first response, and the same key with
 * DIFFERENT params is a hard 400 — "Keys for idempotent requests can only be
 * used with the same parameters they were first used with."
 *
 * So a key built from a SUBSET of the params it protects is a latent 400. The
 * deposit intent key was `portal-deposit-pi-<quote>-<remaining>-<method>`,
 * three values that are stable across a page reload — but the request also
 * carries a Stripe CUSTOMER id resolved by `customers.list({email})` with a
 * fall-through to `customers.create()`. A customer with no email on file skips
 * the lookup entirely and mints a brand-new Stripe customer on EVERY call, so
 * the second page load sent the same key with a different `customer` and
 * Stripe refused it. MEASURED live on acct_1U92k1S2gQwvwaW5: first call 200,
 * second call 500 with that exact text, and the homeowner is left on
 * "Preparing secure payment..." for ever because the portal only renders the
 * form once a client_secret arrives.
 *
 * Hashing the params makes the key a genuine function of them, which is the
 * only shape that cannot produce that 400. The protection the key exists for
 * is unchanged in the normal case: nothing in these params is a timestamp or a
 * nonce, so a reload with the same quote, amount, method and customer hashes
 * identically and Stripe returns the FIRST intent rather than minting a second
 * one. When the customer id genuinely does churn the key now changes with it —
 * a new intent instead of a dead end — and the capture-side re-validation in
 * confirm_deposit_payment and stripe-webhook is what catches the double.
 */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  // Key order is not part of a request's identity, so it must not be part of
  // the fingerprint: two objects that differ only in insertion order have to
  // hash the same or the key stops being stable across a code edit.
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

async function paramsFingerprint(params: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(params)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Stripe's own classification of the 400 above, on either of the two spellings the SDK exposes. */
function isIdempotencyConflict(e: unknown): boolean {
  const err = e as { type?: string; rawType?: string; message?: string } | null;
  return err?.type === "idempotency_error" || err?.rawType === "idempotency_error" ||
    (typeof err?.message === "string" && err.message.includes("Keys for idempotent requests"));
}

/**
 * ── THE CASH-LEDGER ROW FOR A SETTLED DEPOSIT ──
 *
 * A portal deposit used to write an invoice and a quote-ledger credit and
 * NOTHING in public.payments. MEASURED against real Stripe: three successful
 * portal deposits produced zero payments rows. The deposit branch of
 * stripe-webhook's payment_intent.succeeded did not write one either — only its
 * `invoice_id` branch does — so there was no writer at all, not merely a
 * delayed one.
 *
 * That matters for exactly one reason, and it is not reporting: Reports.tsx
 * takes revenue from invoices.amount_paid, so revenue was never understated.
 * But `payments.refunded_cents` is the ONLY refund term in the codebase
 * (Reports.tsx:311-320 and manage-invoices' refund path, which walks the
 * payments rows for an invoice and decrements them), so a refund issued against
 * a portal deposit had no row to decrement and left the books reading fully
 * collected after the money went back.
 *
 * WHERE THE ROW BELONGS: in BOTH writers, the same arrangement the deposit
 * INVOICE already uses. This action is synchronous and fires the moment a card
 * settles, so it is the one that runs when the webhook is delayed, dropped, or
 * — as this week — pointed at a signing secret that does not match. The webhook
 * is the one that runs when the browser never comes back, and it is the only
 * one that exists for an ACH debit that settles days later. Either can be the
 * one that is lost, so both write and the database arbitrates.
 *
 * WHAT MAKES THEM IDEMPOTENT WITH RESPECT TO EACH OTHER: `stripe_charge_id`.
 * payments_stripe_charge_uk is UNIQUE (company_id, stripe_charge_id) WHERE the
 * id is NOT NULL — verified against the live schema — and a PaymentIntent has
 * exactly one successful charge, so the second writer to arrive takes a 23505
 * and stops. Note what that constraint does NOT cover: there is no unique index
 * on stripe_payment_intent_id, and there must not be one, because the batch
 * checkout path in stripe-webhook deliberately writes one payments row PER
 * INVOICE all carrying the same session PaymentIntent. So the charge id is the
 * key that works, and it is why this row now sets it.
 *
 * The pre-insert read is the belt to that braces, for the one case the index
 * cannot see: a settled intent whose latest_charge came back null. It can lose
 * a race; the constraint cannot; both are cheap.
 */
async function recordDepositPaymentRow(args: {
  companyId: string;
  customerId: string | null;
  invoiceId: string | null;
  intentId: string;
  chargeId: string | null;
  amountCents: number;
  baseCents: number;
  feeCents: number;
  isAch: boolean;
}): Promise<void> {
  // payments.customer_id is NOT NULL. Nothing is gained by attempting an insert
  // that Postgres will reject, and a caught 23502 reads like the dedup path.
  if (!args.customerId) {
    console.error("[client-portal] deposit NOT written to the cash ledger: no customer_id (the column is NOT NULL)", {
      companyId: args.companyId, intent: args.intentId,
    });
    return;
  }
  // A payments row with no invoice_id is invisible to the refund path, which
  // finds the rows to decrement BY invoice. Still worth writing — the cash is
  // then at least in the ledger the Payments screen reads — but say so.
  if (!args.invoiceId) {
    console.error("[client-portal] deposit cash-ledger row has NO invoice_id; a refund against it will not find it", {
      companyId: args.companyId, customerId: args.customerId, intent: args.intentId,
    });
  }
  const { data: booked, error: bookedErr } = await supabase
    .from("payments")
    .select("id")
    .eq("company_id", args.companyId)
    .eq("stripe_payment_intent_id", args.intentId)
    .limit(1);
  // A discarded error here would read as "not booked yet" and put a SECOND row
  // in the cash ledger for one payment, which overstates refundable cash.
  // Skipping leaves the invoice and the quote ledger correct either way.
  if (bookedErr) {
    console.error("[client-portal] could not check the payments ledger for this deposit; NOT inserting a payment row", {
      companyId: args.companyId, intent: args.intentId, error: bookedErr,
    });
    return;
  }
  if (booked && booked.length > 0) {
    console.log(`[client-portal] deposit ${args.intentId} is already in the payments ledger`);
    return;
  }
  const { error: payErr } = await supabase.from("payments").insert({
    company_id: args.companyId,
    invoice_id: args.invoiceId,
    customer_id: args.customerId,
    amount_cents: args.amountCents,
    net_cents: args.baseCents,
    fee_cents: args.feeCents,
    method: args.isAch ? "ach" : "card",
    status: "succeeded",
    notes: args.isAch ? "Deposit paid by bank transfer in the customer portal" : "Deposit paid by client in the customer portal",
    stripe_payment_intent_id: args.intentId,
    stripe_charge_id: args.chargeId,
  });
  if (payErr && payErr.code === "23505") {
    console.log(`[client-portal] deposit charge ${args.chargeId} already in the payments ledger — skipping`);
    return;
  }
  if (payErr) {
    // Loud, and never fatal to the response: the charge succeeded at Stripe and
    // the invoice is correct, so the customer must not be told it failed. But
    // this is the row a refund decrements, and without it a refund on this
    // deposit will silently find nothing.
    console.error("[client-portal] DEPOSIT RECORDED BUT NOT IN THE CASH LEDGER — a refund against it will have no payments row to decrement", {
      companyId: args.companyId, customerId: args.customerId, invoiceId: args.invoiceId,
      intent: args.intentId, chargeId: args.chargeId, error: payErr,
    });
  }
}

/** The charge behind a settled PaymentIntent, however the SDK expanded it. */
function chargeIdOf(intent: { latest_charge?: unknown }): string | null {
  const lc = intent.latest_charge;
  if (typeof lc === "string") return lc;
  return (lc as { id?: string } | null | undefined)?.id ?? null;
}

/**
 * Writes a method the homeowner saved in the portal to customer_payment_methods,
 * the only place office autopay and Collect Payment look (IP-26, IP-37). The
 * wallet and a payment with "Save payment method" ticked both kept the method at
 * Stripe and nowhere else, so the office could never charge it.
 *
 * Whether a method may be written is decided in _shared/portal-saved-method.ts:
 * only a card or a US bank account, attached to the Stripe customer the intent
 * names. Rows go in with autopay off and not the default; the office turns
 * autopay on.
 *
 * It never throws. Its callers have already confirmed a payment or a saved
 * method with the homeowner, and nothing about that may be undone because this
 * write could not be made; every refusal is logged instead.
 *
 * There is no unique index on (company_id, stripe_payment_method_id), so the
 * read below is what stops a second row, the same way manage-invoices dedupes.
 * A failed read writes nothing, because a duplicate row can be picked up by
 * autopay on its own.
 */
async function recordPortalSavedMethod(
  stripe: Stripe,
  args: { companyId: string; customerId: string; stripeCustomerId: string; paymentMethodId: string; via: string },
): Promise<"recorded" | "already" | "unsupported_type" | "failed"> {
  const where = {
    companyId: args.companyId, customerId: args.customerId, paymentMethodId: args.paymentMethodId, via: args.via,
  };
  try {
    const { data: existing, error: existingErr } = await supabase
      .from("customer_payment_methods")
      .select("id")
      .eq("company_id", args.companyId)
      .eq("stripe_payment_method_id", args.paymentMethodId)
      .limit(1);
    if (existingErr) {
      console.error("[client-portal] could not check for an existing saved method; not recording it", { ...where, error: existingErr });
      return "failed";
    }
    if (existing && existing.length > 0) return "already";

    const pm = await stripe.paymentMethods.retrieve(args.paymentMethodId);
    const verdict = savedMethodRecordable(pm, args.stripeCustomerId);
    if (verdict.kind === "unsupported_type") {
      console.warn("[client-portal] saved method is not a card or bank account; not recorded for the office", { ...where, type: verdict.type });
      return "unsupported_type";
    }
    if (verdict.kind === "not_attached") {
      console.error("[client-portal] saved method is not attached to the intent's Stripe customer; not recorded", {
        ...where, stripeCustomerId: args.stripeCustomerId,
      });
      return "failed";
    }
    // company_id is explicit: the set_company_id trigger reads auth_company_id(),
    // which is null under the service role.
    const { error: insertErr } = await supabase.from("customer_payment_methods").insert({
      company_id: args.companyId,
      customer_id: args.customerId,
      stripe_customer_id: args.stripeCustomerId,
      stripe_payment_method_id: args.paymentMethodId,
      payment_type: verdict.details.payment_type,
      brand: verdict.details.brand,
      last4: verdict.details.last4,
      exp_month: verdict.details.exp_month,
      exp_year: verdict.details.exp_year,
      is_default: false,
      autopay_enabled: false,
    });
    if (insertErr) {
      console.error("[client-portal] SAVED METHOD NOT RECORDED -- the office cannot charge it", { ...where, error: insertErr });
      return "failed";
    }
    return "recorded";
  } catch (e) {
    console.error("[client-portal] recording a saved method failed", { ...where, error: e instanceof Error ? e.message : String(e) });
    return "failed";
  }
}

/**
 * Stripe client for the company that owns this customer.
 *
 * The portal authenticates a HOMEOWNER by link token, not a staff JWT, so the
 * tenant has to come from the customer record. Every charge raised here is the
 * pool company's revenue and must settle into their connected account.
 *
 * It takes the company id that resolveCustomer() already established and
 * validated against the token — it no longer re-reads customers.company_id.
 * That second read was its own failure mode, with a bad shape: its error was
 * discarded, so a transient failure was indistinguishable from "no such
 * customer", and the `!companyId` branch then threw ConnectNotReadyError. The
 * outer catch renders that to the homeowner as "This company is not set up to
 * accept online payments yet" — a false statement about a fully onboarded
 * tenant, and the one message that stops them from trying again. Resolving the
 * tenant exactly once, at the token boundary, is both one fewer query and one
 * fewer way to be wrong about which tenant this is.
 */
async function getStripe(companyId: string): Promise<Stripe> {
  return await connectedStripe(supabase, companyId);
}

/**
 * The PaymentIntents on the Stripe customer an invoice names, or null when they
 * could not all be read (IP-07).
 *
 * A portal bank payment comes back "processing" and settles days later, and
 * until then amount_paid is unchanged, so a reopened invoice was charged its
 * whole balance a second time. create_payment_intent reads this list to know
 * what is clearing, and it and confirm_payment read it to find other open forms
 * for the invoice (_shared/invoice-payable.ts decides which intents count).
 *
 * The list is bounded by the invoice's own created_at, never by a window back
 * from now, because an intent minted weeks ago can still be confirmed today. It
 * asks for one intent past the cap so a truncated list is recognisable. A read
 * that threw or was cut short answers null, and null must never be read as
 * "nothing is clearing": that is the answer that charges twice, exactly as with
 * depositHoldCents.
 */
async function listPortalInvoiceIntents(
  stripe: Stripe,
  customer: string,
  invoice: { id: string; created_at: string | null },
): Promise<Stripe.PaymentIntent[] | null> {
  const gte = portalInFlightListCreatedGte(invoice.created_at);
  let intents: Stripe.PaymentIntent[];
  try {
    intents = await stripe.paymentIntents
      .list({ customer, limit: 100, ...(gte !== null ? { created: { gte } } : {}) })
      .autoPagingToArray({ limit: PORTAL_IN_FLIGHT_LIST_CAP + 1 });
  } catch (e) {
    console.error("[client-portal] could not list this invoice's payment intents", {
      invoiceId: invoice.id, customer, error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
  if (intents.length > PORTAL_IN_FLIGHT_LIST_CAP) {
    console.error("[client-portal] this invoice's payment intent list was truncated; not trusting it", {
      invoiceId: invoice.id, customer, count: intents.length, cap: PORTAL_IN_FLIGHT_LIST_CAP,
    });
    return null;
  }
  return intents;
}

/**
 * What the emailed Stripe-hosted invoice has taken or is taking that the row
 * does not show yet, or null when it could not all be read (IP-07 review).
 *
 * manage-invoices sends a Stripe invoice for the same balance, and the
 * PaymentIntent behind a payment on that invoice is Stripe's own. It has no
 * invoice_id in its metadata, so the in-flight sum above never counts it, and a
 * bank payment through the emailed link is "processing" for days before
 * invoice.paid books anything. The Stripe invoice's own payments list is the
 * record of it (_shared/invoice-payable.ts decides what counts).
 *
 * An intent's status is taken from the customer's list already read when it is
 * there, and fetched otherwise: the hosted invoice can sit on a different
 * customer than the one the portal stored. Nothing here is cancelled. Those
 * intents belong to Stripe's invoice, and cancelling one would break the link
 * the homeowner was emailed. Like the list read, a read that threw or was cut
 * short answers null, never "nothing is clearing". The one exception is a
 * Stripe invoice that is not on this account at all (deleted, or made on an
 * account the company has since reconnected away from): it cannot collect
 * anything, so nothing is clearing through it, and answering null would refuse
 * the homeowner's payment on every attempt.
 */
async function readHostedInvoiceInFlightCents(
  stripe: Stripe,
  invoice: { id: string; stripe_invoice_id: string; amount_paid: number | null },
  listed: ReadonlyArray<Stripe.PaymentIntent>,
): Promise<number | null> {
  const where = { invoiceId: invoice.id, stripeInvoiceId: invoice.stripe_invoice_id };
  try {
    let retrieveError: unknown = null;
    const stripeInvoice = await stripe.invoices.retrieve(invoice.stripe_invoice_id).catch((e: unknown) => {
      retrieveError = e;
      return null;
    });
    if (!stripeInvoice) {
      const error = retrieveError instanceof Error ? retrieveError.message : String(retrieveError);
      if (stripeResourceMissing(retrieveError)) {
        console.warn("[client-portal] the invoice's Stripe invoice is not on this account; nothing can be clearing through it", {
          ...where, error,
        });
        return 0;
      }
      console.error("[client-portal] could not read the hosted invoice", { ...where, error });
      return null;
    }
    const hostedPayments: Array<{
      status?: string | null;
      amount_requested?: number | null;
      payment?: { type?: string | null; payment_intent?: string | { id?: string | null } | null } | null;
    }> = await stripe.invoicePayments
      .list({ invoice: invoice.stripe_invoice_id, limit: 100 })
      .autoPagingToArray({ limit: PORTAL_IN_FLIGHT_LIST_CAP + 1 });
    if (hostedPayments.length > PORTAL_IN_FLIGHT_LIST_CAP) {
      console.error("[client-portal] the hosted invoice's payment list was truncated; not trusting it", {
        ...where, count: hostedPayments.length, cap: PORTAL_IN_FLIGHT_LIST_CAP,
      });
      return null;
    }
    const statusById = new Map<string, string>();
    for (const intent of listed) {
      if (typeof intent.id === "string" && typeof intent.status === "string") statusById.set(intent.id, intent.status);
    }
    const payments = [];
    for (const hp of hostedPayments) {
      let intentStatus: string | null = null;
      // Only an open payment's intent matters, and only one backed by an intent
      // can be told apart; an open payment of any other kind fails closed.
      if (hp.status === "open" && hp.payment?.type === "payment_intent") {
        const ref = hp.payment.payment_intent;
        const intentId = typeof ref === "string" ? ref : ref?.id ?? null;
        if (intentId) {
          intentStatus = statusById.get(intentId) ?? null;
          if (intentStatus === null) {
            const intent = await stripe.paymentIntents.retrieve(intentId);
            intentStatus = typeof intent?.status === "string" ? intent.status : null;
          }
        }
      }
      payments.push({ status: hp.status ?? null, amount_requested: hp.amount_requested ?? null, intentStatus });
    }
    const cents = portalHostedInvoiceInFlightCents({
      stripeAmountPaidCents: stripeInvoice?.amount_paid,
      localAmountPaidCents: invoice.amount_paid,
      payments,
    });
    if (cents === null) {
      console.error("[client-portal] could not tell what the hosted invoice has clearing; not trusting it", where);
      return null;
    }
    return cents;
  } catch (e) {
    console.error("[client-portal] could not read the hosted invoice's payments", {
      ...where, error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

/** Cancelled deposit replays re-minted under a fresh key before the last try goes unkeyed. */
const PORTAL_DEPOSIT_REMINT_CAP = 3;

/**
 * The deposit intent a homeowner can actually confirm, given the one the keyed
 * create handed back (QT-02 review).
 *
 * The deposit key is a hash of the params, and none of them change when a
 * declined quote goes back to sent, so for a day Stripe replays the first
 * answer for that key, even though decline_quote has since cancelled that
 * intent. A replay reports the status the intent had when it was created, so
 * the intent is read again. A cancelled one is minted anew under a key naming
 * it, so a retry of this request gets the same new intent; if that one was
 * cancelled too, the next key names it, and the last try goes without a key.
 * A read that fails hands back what the create answered: that is no worse than
 * before this check, and the homeowner is never left without a form.
 */
async function remintCancelledDepositReplay(
  stripe: Stripe,
  intent: Stripe.PaymentIntent,
  params: Parameters<Stripe["paymentIntents"]["create"]>[0],
  depositIntentKey: string,
  where: Record<string, unknown>,
): Promise<Stripe.PaymentIntent> {
  let current = intent;
  for (let attempt = 0; attempt < PORTAL_DEPOSIT_REMINT_CAP; attempt++) {
    let status: string | null;
    try {
      status = (await stripe.paymentIntents.retrieve(current.id)).status ?? null;
    } catch (e) {
      console.warn("[client-portal] could not re-read the deposit intent; handing back the one created", {
        ...where, paymentIntentId: current.id, error: e instanceof Error ? e.message : String(e),
      });
      return current;
    }
    if (!depositReplayNeedsRemint(status)) return current;
    console.warn("[client-portal] the idempotent deposit create replayed a cancelled intent; minting a new one", {
      ...where, replayedPaymentIntentId: current.id, attempt,
    });
    if (attempt === PORTAL_DEPOSIT_REMINT_CAP - 1) return await stripe.paymentIntents.create(params);
    current = await stripe.paymentIntents.create(params, { idempotencyKey: `${depositIntentKey}-remint-${current.id}` });
  }
  return current;
}

/**
 * The Stripe customers on the connected account that are this CRM customer's,
 * or null when a read or a Stripe call failed (IP-46).
 *
 * The first customer for the email is no longer the answer: two CRM customers
 * who share an email would see and detach each other's cards. The candidates are
 * the customers the email returns and the ones this CRM customer's own rows name
 * (customer_payment_methods, then invoices newest first), and
 * _shared/portal-stripe-customer.ts decides which are owned. Referenced ids past
 * PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP are hidden and logged, never refused, and
 * a referenced customer Stripe no longer has is skipped. null means only that
 * something could not be read, and callers answer it with a retryable 503.
 */
async function resolvePortalStripeCustomers(
  stripe: Stripe,
  args: { companyId: string; customerId: string; email: string | null },
): Promise<Array<{ id: string; viaEmail: boolean }> | null> {
  const where = { companyId: args.companyId, customerId: args.customerId };
  const { data: savedRows, error: savedErr } = await supabase
    .from("customer_payment_methods")
    .select("stripe_customer_id")
    .eq("company_id", args.companyId)
    .eq("customer_id", args.customerId);
  if (savedErr) {
    console.error("[client-portal] could not read the saved methods' Stripe customers", { ...where, error: savedErr });
    return null;
  }
  const { data: invoiceRows, error: invoiceErr } = await supabase
    .from("invoices")
    .select("stripe_customer_id")
    .eq("company_id", args.companyId)
    .eq("customer_id", args.customerId)
    .not("stripe_customer_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(50);
  if (invoiceErr) {
    console.error("[client-portal] could not read the invoices' Stripe customers", { ...where, error: invoiceErr });
    return null;
  }
  const savedIds = (savedRows ?? []).map((r) => r.stripe_customer_id).filter((id): id is string => typeof id === "string" && id !== "");
  const invoiceIds = (invoiceRows ?? []).map((r) => r.stripe_customer_id).filter((id): id is string => typeof id === "string" && id !== "");

  const candidates: PortalStripeCustomerCandidate[] = [];
  const metadataOwner = (c: { metadata?: Record<string, string> | null }): string | null => {
    const v = c.metadata?.[PORTAL_STRIPE_CUSTOMER_OWNER_KEY];
    return typeof v === "string" && v !== "" ? v : null;
  };
  try {
    if (args.email) {
      const listed = await stripe.customers.list({ email: args.email, limit: 10 });
      for (const c of listed.data) candidates.push({ id: c.id, metadataCustomerId: metadataOwner(c), viaEmail: true });
    }
    const plan = portalReferencedIdsToRetrieve({
      savedMethodIds: savedIds,
      invoiceIdsNewestFirst: invoiceIds,
      alreadyListed: new Set(candidates.map((c) => c.id)),
      cap: PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP,
    });
    if (plan.dropped.length > 0) {
      console.warn("[client-portal] more referenced Stripe customers than the portal reads; the rest are hidden", {
        ...where, dropped: plan.dropped,
      });
    }
    for (const id of plan.retrieve) {
      const got = await stripe.customers.retrieve(id).catch((e: unknown) => {
        // A legacy id Stripe no longer has must not lock the homeowner out.
        if ((e as { code?: string } | null)?.code === "resource_missing") return null;
        throw e;
      });
      if (!got) {
        console.warn("[client-portal] a referenced Stripe customer no longer exists; skipped", { ...where, stripeCustomer: id });
        continue;
      }
      const customer = got as { deleted?: boolean; metadata?: Record<string, string> | null };
      if (customer.deleted) candidates.push({ id, deleted: true, metadataCustomerId: null, viaEmail: false });
      else candidates.push({ id, metadataCustomerId: metadataOwner(customer), viaEmail: false });
    }
  } catch (e) {
    console.error("[client-portal] could not read the homeowner's Stripe customers", {
      ...where, error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }

  const ids = [...new Set(candidates.map((c) => c.id))];
  const referencedByOthers = new Set<string>();
  if (ids.length > 0) {
    const { data: otherSaved, error: otherSavedErr } = await supabase
      .from("customer_payment_methods")
      .select("customer_id, stripe_customer_id")
      .eq("company_id", args.companyId)
      .in("stripe_customer_id", ids)
      .neq("customer_id", args.customerId)
      .limit(1000);
    if (otherSavedErr) {
      console.error("[client-portal] could not read who else references these Stripe customers", { ...where, error: otherSavedErr });
      return null;
    }
    const { data: otherInvoices, error: otherInvoicesErr } = await supabase
      .from("invoices")
      .select("customer_id, stripe_customer_id")
      .eq("company_id", args.companyId)
      .in("stripe_customer_id", ids)
      .neq("customer_id", args.customerId)
      .limit(1000);
    if (otherInvoicesErr) {
      console.error("[client-portal] could not read who else references these Stripe customers", { ...where, error: otherInvoicesErr });
      return null;
    }
    for (const r of [...(otherSaved ?? []), ...(otherInvoices ?? [])]) {
      if (r.stripe_customer_id && r.customer_id !== args.customerId) referencedByOthers.add(r.stripe_customer_id);
    }
  }

  let emailSharedInCompany = false;
  if (args.email) {
    const { count, error: sharedErr } = await supabase
      .from("customers")
      .select("id", { count: "exact", head: true })
      .eq("company_id", args.companyId)
      .eq("email", args.email)
      .neq("id", args.customerId);
    if (sharedErr) {
      console.error("[client-portal] could not read whether this email is shared in the company", { ...where, error: sharedErr });
      return null;
    }
    emailSharedInCompany = (count ?? 0) > 0;
  }

  return portalOwnedStripeCustomerIds({
    customerId: args.customerId,
    referencedIds: [...savedIds, ...invoiceIds],
    referencedByOthers,
    candidates,
    emailSharedInCompany,
  });
}

/** More Stripe customers than this on one email is not one homeowner; the decline read refuses rather than guess. */
const PORTAL_DEPOSIT_CUSTOMERS_CAP = 20;

/**
 * The PaymentIntents a quote's deposit could have been minted on, or null when
 * they could not all be read (QT-02 review).
 *
 * create_deposit_payment_intent mints on an owned Stripe customer this email
 * list returns, or on a new customer carrying the email (IP-46,
 * portalDepositStripeCustomer), and nothing stores which. The two must agree: a
 * deposit is only ever minted on a customer this listing reads (QT-02). So this lists every customer with that email and the
 * intents on each. With no email every deposit went to a throwaway customer
 * that cannot be found again, so the whole account is listed instead. Either
 * way the list is bounded by the quote's created_at, which no deposit intent
 * for it can predate, and asks for one past the cap so a cut list is
 * recognisable. A read that threw or was cut short answers null, and null must
 * never be read as "no open forms": that is the answer that lets a declined
 * quote be paid.
 */
async function listPortalQuoteDepositIntents(
  stripe: Stripe,
  quote: { id: string; created_at: string | null },
  cust: { email: string | null },
): Promise<Stripe.PaymentIntent[] | null> {
  const gte = portalInFlightListCreatedGte(quote.created_at);
  const created = gte !== null ? { created: { gte } } : {};
  const where = { quoteId: quote.id, byEmail: Boolean(cust.email) };
  try {
    let intents: Stripe.PaymentIntent[] = [];
    if (cust.email) {
      const customers = await stripe.customers.list({ email: cust.email, limit: 100 });
      if (customers.has_more || customers.data.length > PORTAL_DEPOSIT_CUSTOMERS_CAP) {
        console.error("[client-portal] too many Stripe customers share this email to read their deposit forms", {
          ...where, count: customers.data.length, cap: PORTAL_DEPOSIT_CUSTOMERS_CAP,
        });
        return null;
      }
      for (const customer of customers.data) {
        const room = PORTAL_IN_FLIGHT_LIST_CAP + 1 - intents.length;
        if (room <= 0) break;
        const page: Stripe.PaymentIntent[] = await stripe.paymentIntents
          .list({ customer: customer.id, limit: 100, ...created })
          .autoPagingToArray({ limit: room });
        intents = intents.concat(page);
      }
    } else {
      intents = await stripe.paymentIntents
        .list({ limit: 100, ...created })
        .autoPagingToArray({ limit: PORTAL_IN_FLIGHT_LIST_CAP + 1 });
    }
    if (intents.length > PORTAL_IN_FLIGHT_LIST_CAP) {
      console.error("[client-portal] this quote's deposit intent list was truncated; not trusting it", {
        ...where, count: intents.length, cap: PORTAL_IN_FLIGHT_LIST_CAP,
      });
      return null;
    }
    return intents;
  } catch (e) {
    console.error("[client-portal] could not list this quote's deposit intents", {
      ...where, error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

/**
 * Which of these deposit intent ids a deposit invoice already carries, or null
 * when the invoices could not be read (QT-02 review). Every deposit booking
 * writes its "Deposit for Quote" invoice with the intent id
 * (invoices_stripe_pi_uk), so that row is what says the money was written down.
 */
async function readBookedDepositIntentIds(ids: string[], companyId: string): Promise<Set<string> | null> {
  const booked = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { data: rows, error: rowsErr } = await supabase
      .from("invoices")
      .select("stripe_payment_intent_id")
      .eq("company_id", companyId)
      .in("stripe_payment_intent_id", chunk);
    if (rowsErr) {
      console.error("[client-portal] could not read which deposit intents are booked", { companyId, count: ids.length, error: rowsErr });
      return null;
    }
    for (const row of (rows || []) as Array<{ stripe_payment_intent_id: string | null }>) {
      if (row.stripe_payment_intent_id) booked.add(row.stripe_payment_intent_id);
    }
  }
  return booked;
}

/**
 * Which of these intent ids already have a payments row, or null when the
 * ledger could not be read (IP-07 review).
 *
 * A succeeded intent counts as clearing until it is booked, so a failed read
 * must never be taken as "none booked" either: that direction would refuse or
 * shrink a payment rather than double it, but it would do so on a guess.
 *
 * Deliberately NOT filtered by company_id, for the reason confirm_payment's
 * ledger guard gives: an intent id is globally unique, and these were listed
 * through the tenant's own connected client, so a company filter could only
 * hide a row and make booked money look unbooked.
 */
async function readBookedIntentIds(ids: string[]): Promise<Set<string> | null> {
  const booked = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { data: rows, error: rowsErr } = await supabase
      .from("payments")
      .select("stripe_payment_intent_id")
      .in("stripe_payment_intent_id", chunk);
    if (rowsErr) {
      console.error("[client-portal] could not read which payment intents are booked", { count: ids.length, error: rowsErr });
      return null;
    }
    for (const row of (rows || []) as Array<{ stripe_payment_intent_id: string | null }>) {
      if (row.stripe_payment_intent_id) booked.add(row.stripe_payment_intent_id);
    }
  }
  return booked;
}

/**
 * Cancel open portal intents for an invoice, so a form another tab or device
 * still holds can no longer debit the homeowner (IP-07 review). A
 * PaymentIntent's client_secret never expires, and stripe.confirmPayment goes
 * straight to Stripe, so nothing on this server sees that second confirm.
 *
 * Best effort, and it never throws. By the time it runs either a payment has
 * already moved money (confirm_payment) or the answer to the homeowner does not
 * depend on it (create_payment_intent). An intent confirmed in the moment
 * between the list and the cancel refuses the cancel, and that is logged.
 */
async function cancelPortalIntents(
  stripe: Stripe,
  ids: string[],
  context: { invoiceId: string; via: string },
): Promise<void> {
  for (const id of ids) {
    try {
      await stripe.paymentIntents.cancel(id, { cancellation_reason: "duplicate" });
      console.log("[client-portal] cancelled an open payment form for this invoice", { ...context, paymentIntentId: id });
    } catch (e) {
      console.warn("[client-portal] could not cancel an open payment form for this invoice", {
        ...context, paymentIntentId: id, error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/**
 * Resolve a portal token to the customer AND the tenant it belongs to.
 *
 * The tenant is not incidental. This function runs with verify_jwt=false and a
 * SERVICE-ROLE client, so RLS is off entirely and every query is only as scoped
 * as the filters written on it. Anything reached from here must be constrained
 * by this company_id explicitly.
 */
async function resolveCustomer(
  token: string,
): Promise<{ customerId: string; companyId: string } | null> {
  const { data, error } = await supabase
    .from("client_portal_tokens")
    .select("customer_id, company_id, expires_at, revoked, revoked_at")
    .eq("token", token)
    .maybeSingle();
  if (error || !data) return null;

  // TWO revocation columns, and this used to read one of them. revoked_at is
  // the column the original schema shipped and the one a support script or a
  // hand-written UPDATE reaches for by name; `revoked` arrived later in a
  // reconciliation migration. A link "revoked" by stamping revoked_at kept
  // working. The database now mirrors the two (client_portal_token_guard), and
  // this reads both, so neither layer is the only thing standing between a
  // revoked link and a customer's invoices.
  if (data.revoked || data.revoked_at) return null;

  // A MISSING EXPIRY IS NOT "FOREVER", IT IS A REFUSAL.
  // `data.expires_at &&` is what made every mailed link immortal: all three
  // INSERT mint paths omitted the column, NULL is falsy, and so the one check
  // that could have stopped a two-year-old link was skipped for exactly the
  // rows that needed it. expires_at is now NOT NULL with a 90-day default, so
  // a null here means the row predates that migration or was written around
  // it — either way it is a credential with no stated lifetime, and this is a
  // customer's billing surface. Fail closed; the office resends, which mints.
  if (!data.expires_at || new Date(data.expires_at).getTime() < Date.now()) return null;

  // The customer is the authority on which tenant this is; the token carries a
  // company_id too, and the two disagreeing means the row is malformed. Refuse
  // rather than pick one — under the service role a wrong guess reads across a
  // tenant boundary with nothing left to stop it.
  const { data: cust, error: custErr } = await supabase
    .from("customers")
    .select("company_id")
    .eq("id", data.customer_id)
    .maybeSingle();
  // Fails CLOSED, which is the right direction — but it has to say so out loud.
  // Unbound, a transient failure here is served to the homeowner as "Invalid or
  // expired link", word for word what a revoked token gets, and the support call
  // that follows has nothing behind it in the logs. This is also the single
  // point where the tenant for the whole request is decided, so a wrong answer
  // here is a wrong answer everywhere below it.
  if (custErr) {
    console.error("[client-portal] tenant resolution failed; refusing the token", {
      customerId: data.customer_id,
      error: custErr,
    });
    return null;
  }
  const companyId = cust?.company_id as string | undefined;
  if (!companyId) return null;
  if (data.company_id && data.company_id !== companyId) return null;

  // touch last_used
  supabase
    .from("client_portal_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("token", token)
    .then(() => {});

  return { customerId: data.customer_id as string, companyId };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const { token, action } = body as { token?: string; action?: string };
    if (!token || !action) return json({ error: "token and action required" }, 400);

    // BEFORE resolveCustomer(). The 401 below is the same for a token that
    // never existed, one that expired and one that was revoked -- which is
    // correct, and is also exactly why an attacker can grind it. Limiting
    // ahead of the lookup keeps the 429 from becoming the oracle the 401
    // refuses to be: a guessed token and a real one are throttled alike,
    // because at this point the function has not looked either of them up.
    const limit = await enforceRateLimits(supabase, portalRateLimitRules(action, token, clientIp(req)));
    if (!limit.allowed) {
      console.warn("[client-portal] rate limited", { action, rule: limit.rejectedBy });
      return rateLimitedResponse(limit, corsHeaders);
    }

    const resolved = await resolveCustomer(token);
    if (!resolved) return json({ error: "Invalid or expired link" }, 401);
    const { customerId, companyId: portalCompanyId } = resolved;

    // ── BOOTSTRAP — sidebar + company info ──
    if (action === "bootstrap") {
      const [
        { data: customer, error: customerErr },
        { data: company, error: companyErr },
      ] = await Promise.all([
        supabase
          .from("customers")
          .select("id, name, business_name, email, phone, customer_type, address, city, state, zip")
          .eq("id", customerId)
          .single(),
        // Scoped to the token's own tenant. This had NO company filter — just
        // `.limit(1)` — under the service role, so it returned whichever
        // company_settings row came back first. With three companies in the
        // database a homeowner had a two-in-three chance of being shown another
        // pool company's name, phone, email and postal address, and the logo
        // below was then signed out of THAT tenant's storage bucket. An
        // unauthenticated link handing back a working signed URL into someone
        // else's storage is the worst shape this bug could take.
        supabase
          .from("company_settings")
          .select("company_name, phone, email, website, street1, street2, city, state, zip, logo_path")
          .eq("company_id", portalCompanyId)
          .maybeSingle(),
      ]);

      // The customer row is this session's identity, not decoration. `.single()`
      // errors on a transient failure AND on the row having gone away, and
      // neither is a portal worth rendering: an unauthenticated page that shows
      // a nameless account is also exactly what a wrong-tenant page would look
      // like, and a homeowner has no way to tell the difference. Refuse and let
      // the browser retry.
      if (customerErr) {
        console.error("[client-portal] bootstrap customer read failed", {
          companyId: portalCompanyId,
          customerId,
          error: customerErr,
        });
        return json({ error: "Could not load your account; please try again" }, 503);
      }
      // Branding really is optional: a tenant with no company_settings row is a
      // normal state (maybeSingle returns data null with no error) and the page
      // renders unbranded either way. Log and carry on — the thing that must
      // never happen here is substituting SOME OTHER tenant's row, which is what
      // the `.limit(1)` described above used to do.
      if (companyErr) {
        console.error("[client-portal] company_settings read failed; serving the portal unbranded", {
          companyId: portalCompanyId,
          error: companyErr,
        });
      }

      // The portal is unauthenticated, so the browser cannot sign a storage URL
      // itself — the logo has to be signed here, with the service role, or the
      // client sees an unbranded page while their logo sits in the bucket.
      let logoUrl: string | null = null;
      if (company?.logo_path) {
        const stored: string = company.logo_path;
        const slash = stored.indexOf("/");
        if (slash > 0) {
          const { data: signed, error: signErr } = await supabase.storage
            .from(stored.slice(0, slash))
            .createSignedUrl(stored.slice(slash + 1), 3600);
          // Benign and fail-closed: no URL means no logo, and nothing downstream
          // reads this value except an <img>. The property that matters is WHICH
          // bucket path got signed, and that comes from this tenant's own
          // company_settings row (filtered by company_id above) — an
          // unauthenticated caller must never be handed a working signed URL
          // into another tenant's storage.
          if (signErr) console.warn("[client-portal] logo sign failed", signErr.message);
          logoUrl = signed?.signedUrl ?? null;
        }
      }

      // The connected account id goes to the browser too. Every client secret
      // this function mints is created ON the tenant's connected account
      // (bindStripeToAccount), and Stripe.js can only confirm such an intent if
      // it was loaded with the matching { stripeAccount }. Without it the
      // customer-pays leg fails with "No such payment_intent" even after Connect
      // onboarding is complete — a second, independent break behind the first.
      const { data: acct, error: acctErr } = await supabase
        .from("companies")
        .select("stripe_connect_account_id")
        .eq("id", portalCompanyId)
        .maybeSingle();
      // `stripe_account: null` is a CLAIM — "this tenant is not on Connect" —
      // and a failed read must not be allowed to make it. ClientPortal.tsx reads
      // this field directly: null means Stripe.js loads against the bare
      // platform key, and then every confirm on this page dies with "No such
      // payment_intent", which a homeowner reads as their card being declined.
      // _shared/stripe-connect.ts already makes this exact call for this exact
      // column and throws rather than report a null account id, for this exact
      // reason. Match it.
      if (acctErr) {
        console.error("[client-portal] connect account lookup failed", {
          companyId: portalCompanyId,
          error: acctErr,
        });
        return json({ error: "Could not load this page; please try again" }, 503);
      }

      return json({
        customer,
        company: company ? { ...company, logo_url: logoUrl } : company,
        stripe_publishable_key: Deno.env.get("STRIPE_PUBLISHABLE_KEY") || null,
        stripe_account: acct?.stripe_connect_account_id ?? null,
      });
    }

    // ── INVOICES ──
    if (action === "list_invoices") {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, status, amount_due, amount_paid, currency, due_date, issued_at, created_at, description")
        .eq("customer_id", customerId)
        // Drafts and voids are not the customer's business. A draft is the
        // office still working on it; a void is one that should never have
        // existed. Both were being listed, so a homeowner could see — and open —
        // an invoice nobody had decided to send them.
        // refunded / partially_refunded included. These were added to
        // invoice_status for the refund paths, and leaving them out dropped the
        // invoice out of the homeowner's portal entirely — including a
        // partially refunded one that still carries a genuine balance they are
        // expected to pay. A customer cannot pay an invoice they cannot see.
        .in("status", ["sent", "partial", "paid", "bad_debt", "refunded", "partially_refunded"])
        .order("created_at", { ascending: false })
        .limit(100);
      // An empty invoice list is a statement to a homeowner that they owe
      // nothing, and they act on it by not paying. A failed read makes that
      // statement wrongly and `|| []` hides which one happened. Say so instead;
      // the tab can retry, and an error beats a confidently wrong balance.
      if (error) {
        console.error("[client-portal] invoice list failed", { companyId: portalCompanyId, customerId, error });
        return json({ error: "Could not load your invoices; please try again" }, 503);
      }
      return json({ invoices: data || [] });
    }

    if (action === "get_invoice") {
      const { invoice_id } = body as { invoice_id?: string };
      if (!invoice_id) return json({ error: "invoice_id required" }, 400);
      // Named columns, never "*" (IP-14). This is a service-role read and
      // everything it selects is returned to the homeowner's browser, so
      // select("*") handed them internal_notes, created_by, the void and
      // write-off reasons and the Stripe ids, which belong to the office. These
      // are what the portal page and portalInvoiceStanding read, plus
      // property_id for the address below and accept_card / accept_ach for the
      // pay form (IP-21).
      const { data: invoice, error: invoiceErr } = await supabase
        .from("invoices")
        // The columns a homeowner may read, by name. This was `*`, which under
        // the service role handed the link holder the void and write-off
        // reasons, the ids of the staff who created, voided or wrote it off, and
        // the Stripe ids (QT-07). status, amount_due and amount_paid are
        // portalInvoiceStanding's inputs; accept_card and accept_ach decide the
        // methods offered (IP-21). portal-document-columns.test.ts pins the list.
        .select("id, invoice_number, status, description, notes, amount_due, amount_paid, subtotal_cents, tax_cents, currency, issued_at, due_date, sent_at, paid_at, voided_at, created_at, property_id, accept_card, accept_ach, invoice_line_items(id, description, quantity, unit_amount, amount, taxable, sort_order)")
        .eq("id", invoice_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      // 404 is a terminal answer — the portal stops asking and the customer is
      // told an invoice they were emailed a link to does not exist. Only say it
      // when the row genuinely is not there for this customer. `remaining` and
      // `is_past_due` below are computed off this row, so a failed read reaching
      // them would also quote a balance that is not real.
      if (invoiceErr) {
        console.error("[client-portal] invoice read failed", {
          companyId: portalCompanyId, customerId, invoiceId: invoice_id, error: invoiceErr,
        });
        return json({ error: "Could not load this invoice; please try again" }, 503);
      }
      if (!invoice) return json({ error: "Invoice not found" }, 404);
      // A draft is the office still working on it. list_invoices never shows
      // one, so opening it by id must look exactly like an invoice that does not
      // exist, and it is judged before the reads below so it costs nothing. A
      // void invoice IS returned, because the homeowner was emailed its link,
      // but as not payable (IP-01).
      const standing = portalInvoiceStanding(invoice);
      if (standing.kind === "hidden") return json({ error: "Invoice not found" }, 404);

      // Get optional location info if linked. The column is `property_id` —
      // `location_id` does not exist on invoices, so the old lookup was always
      // skipped and the property address never reached the portal.
      let location: any = null;
      if (invoice.property_id) {
        const { data: loc, error: locErr } = await supabase
          .from("locations")
          .select("name, address, city, state, zip")
          .eq("id", invoice.property_id)
          // Belt and braces on a service-role read. property_id comes off this
          // customer's own invoice and invoices carry a composite
          // (company_id, property_id) FK, so it is already in-tenant by
          // construction — but "already in-tenant by construction" is not a
          // filter, RLS is off here, and a service address is precisely the kind
          // of field nobody would notice belonged to someone else.
          .eq("company_id", portalCompanyId)
          .maybeSingle();
        // Optional enrichment: the invoice renders perfectly well without a
        // service address, and nothing is computed from it.
        if (locErr) console.warn("[client-portal] invoice location lookup failed", locErr.message);
        location = loc;
      }
      const { data: customer, error: customerErr } = await supabase
        .from("customers")
        .select("name, business_name, email, phone, address, city, state, zip")
        .eq("id", customerId)
        .maybeSingle();
      // Display only — the bill-to block. Every figure below comes off the
      // invoice row, not this one, so an absent customer costs a header and
      // nothing else.
      if (customerErr) console.warn("[client-portal] invoice customer read failed", customerErr.message);
      // Every figure below comes from that one standing. This used to be
      // `amount_due - amount_paid` alone, and voiding keeps both, so a VOID
      // invoice came back open, unpaid and past due, and the page offered to
      // take money for it (IP-01).
      const payable = standing.kind === "payable";
      const remaining = payable ? standing.remainingCents : 0;
      const isPaid = standing.kind === "paid";
      const isPastDue = payable && Boolean(invoice.due_date) && new Date(invoice.due_date).getTime() < Date.now();
      return json({ invoice, location, customer, computed: { is_paid: isPaid, is_past_due: isPastDue, remaining, payable, standing: standing.kind } });
    }

    // ── CREATE PAYMENT INTENT ──
    if (action === "create_payment_intent") {
      const stripe = await getStripe(portalCompanyId);
      const { invoice_id, save_method, payment_method_type } = body as { invoice_id?: string; save_method?: boolean; payment_method_type?: string };
      if (!invoice_id) return json({ error: "invoice_id required" }, 400);
      const { data: invoice, error: invoiceErr } = await supabase
        .from("invoices")
        // accept_card and accept_ach are the invoice's own payment switches
        // (IP-21); without them every method reads as allowed.
        // created_at bounds the in-flight read below (IP-07), and
        // stripe_payment_intent_id is the intent a credit already stamped on it.
        .select("id, stripe_invoice_id, stripe_customer_id, customer_id, amount_due, amount_paid, currency, status, accept_card, accept_ach, created_at, stripe_payment_intent_id")
        .eq("id", invoice_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      // `amount_due - amount_paid` below becomes a card charge, and
      // `amount_paid` is SUBTRACTED — the same shape as the deposit
      // double-charge. A failed read must not reach that subtraction, and must
      // not be dressed up as a 404 either: 404 tells the browser to stop, and
      // this is retryable.
      if (invoiceErr) {
        console.error("[client-portal] invoice read failed; refusing to create a payment intent", {
          companyId: portalCompanyId, customerId, invoiceId: invoice_id, error: invoiceErr,
        });
        return json({ error: "Could not load this invoice; please try again" }, 503);
      }
      if (!invoice) return json({ error: "Invoice not found" }, 404);
      // Status first, and ABOVE the Stripe customer below, which is written onto
      // the invoice for good (IP-01). This checked only `amount_due -
      // amount_paid`, and voiding keeps both, so a voided invoice opened from an
      // old link got a Stripe customer and an intent the homeowner could
      // confirm. A draft answers as get_invoice and list_invoices do; a void,
      // written-off or refunded invoice is a 409 the page can explain.
      const standing = portalInvoiceStanding(invoice);
      if (standing.kind === "hidden") return json({ error: "Invoice not found" }, 404);
      if (standing.kind === "paid") return json({ error: "Invoice already paid" }, 400);
      if (standing.kind !== "payable") {
        return json({ error: "This invoice can no longer be paid online", code: "invoice_not_payable" }, 409);
      }
      const remaining = standing.remainingCents;

      // The method is judged against the invoice's own switches, also before a
      // Stripe customer exists (IP-21). The office can switch Card or Bank off on
      // the invoice form, and the portal offered both anyway and minted whatever
      // the request named. The page offers only the accepted methods; this is
      // the boundary for a request that did not come from the page.
      const method = payment_method_type === "us_bank_account" ? "us_bank_account" : "card";
      const accepted = portalPaymentMethods(invoice);
      if (!accepted.includes(method)) {
        return json({
          error: accepted.length ? "This invoice can't be paid that way online" : "This invoice can't be paid online",
          code: "payment_method_not_accepted",
          accepted_methods: accepted,
        }, 409);
      }

      // ── The Stripe customer, and what is already clearing on it (IP-07) ──
      //
      // The in-flight read only sees intents on the customer the invoice names,
      // so every portal intent must be minted on that customer. The write below
      // was last-writer-wins: two tabs opened from the same email each created a
      // customer and each wrote it, and an intent minted on the one overwritten
      // was invisible to this guard from then on. It is a compare-and-set now,
      // and the intent is always minted on the customer that is stored.
      let stripeCustomerId: string;
      // The customer's intents. Undefined for a customer this request created
      // seconds ago, which has none; null when the list could not be read.
      let listed: Stripe.PaymentIntent[] | null | undefined;
      if (invoice.stripe_customer_id) {
        stripeCustomerId = invoice.stripe_customer_id;
        listed = await listPortalInvoiceIntents(stripe, stripeCustomerId, invoice);
      } else {
        const { data: cust, error: custErr } = await supabase
          .from("customers")
          .select("name, email")
          .eq("id", customerId)
          .single();
        // A failed read here does NOT stop the charge. `cust` is undefined, the
        // optional chaining swallows it, and the next line creates a Stripe
        // customer with no name and no email — then writes that customer's id
        // onto the invoice permanently. With save_method on, the homeowner's
        // card is then saved against a customer that has no email, and every
        // wallet action in this file looks customers up BY EMAIL, so the saved
        // card is unreachable from that moment on. Nothing is lost by retrying.
        if (custErr) {
          console.error("[client-portal] customer read failed; refusing to create a Stripe customer", {
            companyId: portalCompanyId, customerId, invoiceId: invoice_id, error: custErr,
          });
          return json({ error: "Could not start this payment; please try again" }, 503);
        }
        // Reuse the homeowner's own Stripe customer (IP-46). This created a new
        // one for every invoice with none, so the references piled up and a
        // card saved on one invoice was on a customer the wallet never read.
        const owned = await resolvePortalStripeCustomers(stripe, {
          companyId: portalCompanyId, customerId, email: cust?.email || null,
        });
        if (!owned) return json({ error: "Could not start this payment; please try again" }, 503);
        const reused = owned[0]?.id ?? null;
        const candidateId = reused
          ?? (await stripe.customers.create({ name: cust?.name, email: cust?.email || undefined, metadata: { customer_id: customerId } })).id;
        // Only while the invoice names no customer. Nothing else writes
        // stripe_customer_id on an existing invoice, so once one is stored it
        // stays stored.
        const { data: claimed, error: claimErr } = await supabase
          .from("invoices")
          .update({ stripe_customer_id: candidateId })
          .eq("id", invoice_id)
          .eq("company_id", portalCompanyId)
          .is("stripe_customer_id", null)
          .select("stripe_customer_id");
        if (claimErr) {
          console.error("[client-portal] could not store the Stripe customer on the invoice; no intent minted", {
            companyId: portalCompanyId, customerId, invoiceId: invoice_id, candidateStripeCustomer: candidateId, error: claimErr,
          });
          return json({ error: "Could not start this payment; please try again" }, 503);
        }
        if (claimed && claimed.length > 0) {
          // A customer this request created seconds ago has no intents and
          // nothing on it can be clearing. A reused one may carry intents from
          // other invoices or a second tab, so they are read.
          stripeCustomerId = candidateId;
          listed = reused ? await listPortalInvoiceIntents(stripe, stripeCustomerId, invoice) : undefined;
        } else {
          // A concurrent request (a second tab) stored its own customer first.
          // Use that one, never the customer just created, and read what is
          // clearing on it.
          const { data: stored, error: storedErr } = await supabase
            .from("invoices")
            .select("stripe_customer_id")
            .eq("id", invoice_id)
            .eq("company_id", portalCompanyId)
            .maybeSingle();
          if (storedErr || !stored?.stripe_customer_id) {
            console.error("[client-portal] lost the Stripe customer claim and could not read the stored one; no intent minted", {
              companyId: portalCompanyId, customerId, invoiceId: invoice_id, candidateStripeCustomer: candidateId, error: storedErr,
            });
            return json({ error: "Could not start this payment; please try again" }, 503);
          }
          console.warn("[client-portal] another request stored this invoice's Stripe customer first; using that one", {
            companyId: portalCompanyId, invoiceId: invoice_id, candidateStripeCustomer: candidateId, reused: Boolean(reused),
          });
          stripeCustomerId = stored.stripe_customer_id;
          listed = await listPortalInvoiceIntents(stripe, stripeCustomerId, invoice);
        }
      }
      if (listed === null) {
        return json({ error: "Could not confirm whether a payment is already clearing; please try again" }, 503);
      }
      let inFlightCents = 0;
      if (listed) {
        // A succeeded intent counts as clearing until it is booked (IP-07
        // review). For a portal bank payment the webhook is its only writer,
        // and until a delivery lands amount_paid still shows the whole balance.
        const toCheck = portalSucceededIntentIdsToCheck(invoice.id, listed, invoice.stripe_payment_intent_id);
        let bookedIntentIds = new Set<string>();
        if (toCheck.length > 0) {
          const booked = await readBookedIntentIds(toCheck);
          if (!booked) {
            return json({ error: "Could not confirm whether a payment is already clearing; please try again" }, 503);
          }
          bookedIntentIds = booked;
          const unbooked = toCheck.filter((id) => !bookedIntentIds.has(id));
          if (unbooked.length > 0) {
            // Money Stripe says arrived and nothing here has written down. It is
            // held off the charge until it is, and the office should look.
            console.warn("[client-portal] a succeeded payment on this invoice is not booked yet; counting it as clearing", {
              companyId: portalCompanyId, invoiceId: invoice.id, paymentIntentIds: unbooked,
            });
          }
        }
        const cents = portalInvoiceInFlightCents(invoice.id, listed, {
          bookedIntentIds,
          stampedIntentId: invoice.stripe_payment_intent_id ?? null,
        });
        if (cents === null) {
          return json({ error: "Could not confirm whether a payment is already clearing; please try again" }, 503);
        }
        inFlightCents = cents;
      }
      if (invoice.stripe_invoice_id && stripeInvoiceIdIsHosted(invoice.stripe_invoice_id)) {
        // A payment through the emailed Stripe invoice is clearing too, and its
        // intent names no invoice, so the sum above never saw it (IP-07 review).
        // Only an in_ id is a Stripe invoice: the webhook's checkout credit
        // stamps the Checkout PaymentIntent's pi_ id in this column, and that
        // payment is already on the row, so there is no hosted invoice to read.
        const hosted = await readHostedInvoiceInFlightCents(
          stripe,
          { id: invoice.id, stripe_invoice_id: invoice.stripe_invoice_id, amount_paid: invoice.amount_paid },
          listed ?? [],
        );
        if (hosted === null) {
          return json({ error: "Could not confirm whether a payment is already clearing; please try again" }, 503);
        }
        inFlightCents += hosted;
      }
      // What is clearing comes off what is charged, as the deposit path does
      // with required - paid - held. With all of it clearing there is nothing to
      // charge, and the page says so instead of offering Pay again.
      const chargeable = portalChargeableCents(remaining, inFlightCents);
      if (listed) {
        // Another tab's form asking for more than may be charged now would
        // overpay, so it is cancelled before anything is answered. With the whole
        // balance clearing that is every open portal form for the invoice. A form
        // for no more than is chargeable keeps working, so two open tabs do not
        // cancel each other on every method switch.
        await cancelPortalIntents(
          stripe,
          portalStaleIntentsToCancel(invoice.id, listed, {
            keepAtOrBelowCents: chargeable.kind === "charge" ? chargeable.cents : 0,
            exceptIntentId: null,
          }),
          { invoiceId: invoice.id, via: "create_payment_intent" },
        );
      }
      if (chargeable.kind === "in_flight") {
        return json({
          error: "A bank payment for this invoice is still processing. Bank payments can take a few business days to clear, and nothing more is due until it does.",
          code: "invoice_payment_in_flight",
          in_flight_cents: chargeable.inFlightCents,
        }, 409);
      }
      const baseCents = chargeable.cents;

      // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
      // Scoped by company_id, and the default is 0.
      //
      // This filtered `.eq("id", 1)`. company_settings.id is a uuid generated
      // from company_id, so Postgres answered 22P02 "invalid input syntax for
      // type uuid" — and the error was destructured away and never checked, so
      // `data` came back null and the `?? 3` fallback took over. The result: a
      // 3% card surcharge applied to every customer of every tenant, including
      // tenants who had deliberately configured none. Charging people money
      // because a query silently failed is the worst kind of default, so the
      // fallback is 0 now: no configured surcharge means no surcharge.
      const { data: ccSettings1, error: ccSettings1Err } = await supabase
        .from("company_settings")
        .select("cc_surcharge_pct")
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      if (ccSettings1Err) console.error("[client-portal] surcharge lookup failed:", ccSettings1Err);
      const CC_SURCHARGE_PCT = Number(ccSettings1?.cc_surcharge_pct ?? 0) / 100;
      const surchargeCents = method === "card" ? Math.round(baseCents * CC_SURCHARGE_PCT) : 0;
      const chargeAmount = baseCents + surchargeCents;

      // One intent per invoice, amount, method, customer and save choice (IP-07
      // review). Every call here minted a new intent, and each client_secret
      // stays live, so two tabs opened from the same email held two forms that
      // could each debit the balance. The key is a hash of the params, as on
      // create_deposit_payment_intent, so the same request hands back the same
      // intent and a genuinely different one gets its own.
      const intentParams = {
        amount: chargeAmount,
        currency: (invoice.currency || "usd").toLowerCase(),
        customer: stripeCustomerId,
        payment_method_types: [method],
        // A bank account verifies instantly or is not offered (QT-11). Undefined
        // for card, so card params and their key are unchanged.
        payment_method_options: portalBankPaymentOptions(method),
        setup_future_usage: save_method ? "off_session" as const : undefined,
        metadata: {
          invoice_id: invoice.id,
          source: "client_portal",
          base_amount_cents: String(baseCents),
          surcharge_cents: String(surchargeCents),
        },
      };
      const intentKey = `portal-invoice-pi-${invoice.id}-${await paramsFingerprint(intentParams)}`;
      let intent: Stripe.PaymentIntent;
      try {
        intent = await stripe.paymentIntents.create(intentParams, { idempotencyKey: intentKey });
      } catch (e) {
        if (isIdempotencyConflict(e)) {
          console.error("[client-portal] invoice intent idempotency key collided even though it is derived from the params; retrying without it", {
            companyId: portalCompanyId, customerId, invoiceId: invoice.id, key: intentKey,
            error: e instanceof Error ? e.message : String(e),
          });
          intent = await stripe.paymentIntents.create(intentParams);
        } else if (method === "us_bank_account" && stripeRefusedPaymentMethodType(e)) {
          // This company's Stripe account cannot take bank payments, or cannot
          // verify them instantly. Not a failure the homeowner can retry: the
          // page offers card for the rest of the session instead of an error
          // beside a spinner (QT-11).
          console.warn("[client-portal] bank payments are not available on this connected account; the portal offers card", {
            companyId: portalCompanyId, customerId, invoiceId: invoice.id,
            error: e instanceof Error ? e.message : String(e),
          });
          return json({
            error: "Bank payments aren't available online yet. Please pay by card.",
            code: "payment_method_unavailable",
            method: "us_bank_account",
          }, 409);
        } else {
          console.error("[client-portal] could not create the invoice payment intent", {
            companyId: portalCompanyId, customerId, invoiceId: invoice.id, chargeAmount,
            error: e instanceof Error ? e.message : String(e),
          });
          return json({
            error: "We could not start this payment. Please try again in a moment.",
            code: "invoice_intent_failed",
          }, 502);
        }
      }
      // Stripe replays a key's first answer for a day, even when that intent has
      // since been cancelled (by a payment in another tab, above or in
      // confirm_payment). A form on it could never be confirmed, so mint a fresh
      // one. The list read before the cancels above can only show an intent
      // cancelled earlier; one cancelled just now asked for more than these
      // params, so it cannot be their replay.
      if (listed && portalReplayedIntentUnusable(intent.id, listed)) {
        console.warn("[client-portal] the idempotent create replayed an intent that can no longer be confirmed; minting a new one", {
          companyId: portalCompanyId, invoiceId: invoice.id, replayedPaymentIntentId: intent.id,
        });
        intent = await stripe.paymentIntents.create(intentParams);
      }

      return json({
        client_secret: intent.client_secret,
        payment_intent_id: intent.id,
        base_amount_cents: baseCents,
        surcharge_cents: surchargeCents,
        surcharge_pct: CC_SURCHARGE_PCT * 100,
        total_amount_cents: chargeAmount,
      });
    }

    // ── MARK PAID after successful Stripe Elements confirm ──
    if (action === "confirm_payment") {
      const stripe = await getStripe(portalCompanyId);
      const { payment_intent_id } = body as { payment_intent_id?: string };
      if (!payment_intent_id) return json({ error: "payment_intent_id required" }, 400);
      const intent = await stripe.paymentIntents.retrieve(payment_intent_id);
      const invoiceId = intent.metadata?.invoice_id;
      if (!invoiceId) return json({ error: "Unknown payment" }, 400);
      const { data: invoice, error: invoiceErr } = await supabase
        .from("invoices")
        // status decides whether this money may be applied at all; notes is
        // where a held payment is written down. Without status every payment
        // here would be held, and nothing but invoice-payable-wiring.test.ts
        // would notice. stripe_payment_intent_id is how a credit the webhook
        // already made is recognised (IP-02). stripe_customer_id and created_at
        // find the invoice's other open payment forms (IP-07 review).
        .select("id, company_id, customer_id, invoice_number, amount_due, amount_paid, status, notes, stripe_payment_intent_id, stripe_customer_id, created_at")
        .eq("id", invoiceId)
        .eq("customer_id", customerId)
        .maybeSingle();
      // The money has ALREADY moved by the time this runs: the card was
      // confirmed in the browser and this action's only job is to write it down.
      // Unbound, a failed read here answered 404 "Invoice not found" — terminal,
      // so the browser never retries, and the payment is never credited. The
      // homeowner has paid, the invoice still shows a balance, and the office
      // chases them for money already in the tenant's Stripe account. 503 is
      // retryable and this whole action is idempotent by design (the payments
      // guard just below), so retrying it is safe.
      if (invoiceErr) {
        console.error("[client-portal] PAID BUT NOT CREDITED — invoice read failed after a successful charge", {
          companyId: portalCompanyId, customerId, invoiceId, paymentIntentId: intent.id, error: invoiceErr,
        });
        return json({ error: "Could not confirm this payment; please refresh in a moment" }, 503);
      }
      if (!invoice) return json({ error: "Invoice not found" }, 404);
      // "Save payment method for future services" (IP-37). Stripe keeps the
      // method on the customer, and the office can only charge what is in
      // customer_payment_methods, so it is recorded here, once this invoice is
      // known to be this customer's. Before the credit, and for a processing
      // bank debit too, because the homeowner's consent was given at confirm.
      // The recorder never throws, so the credit below is unaffected.
      const saving = paymentIntentSaveDecision(intent);
      if (saving.kind === "record") {
        await recordPortalSavedMethod(stripe, {
          companyId: portalCompanyId,
          customerId,
          stripeCustomerId: saving.stripeCustomerId,
          paymentMethodId: saving.paymentMethodId,
          via: "confirm_payment",
        });
      }
      // This payment has moved money, so every other open portal form for the
      // invoice is now a second debit waiting to happen: a second tab, or the
      // phone the emailed link was first opened on. Its client_secret never
      // expires and stripe.confirmPayment would not ask this server, so cancel
      // them (IP-07 review). Both customers are listed, the one the invoice
      // names and the one this intent is on, in case an older path left them
      // different. A list or cancel failure is logged and never changes the
      // answer: the money has already moved.
      if (intent.status === "processing" || intent.status === "succeeded") {
        const intentCustomer = typeof intent.customer === "string" ? intent.customer : intent.customer?.id ?? null;
        const siblingCustomers = [...new Set([invoice.stripe_customer_id, intentCustomer])]
          .filter((c): c is string => typeof c === "string" && c !== "");
        for (const siblingCustomer of siblingCustomers) {
          const listed = await listPortalInvoiceIntents(stripe, siblingCustomer, invoice);
          if (!listed) continue;
          await cancelPortalIntents(
            stripe,
            portalStaleIntentsToCancel(invoice.id, listed, { keepAtOrBelowCents: 0, exceptIntentId: intent.id }),
            { invoiceId: invoice.id, via: "confirm_payment" },
          );
        }
      }
      if (intent.status === "succeeded") {
        // This action is re-entrant — a refresh or a double submit calls it
        // again with the same intent. The ledger row is the guard: if this
        // intent is already booked, do nothing rather than credit it twice.
        //
        // Deliberately NOT filtered by company_id, and that is the safe
        // direction here. A Stripe payment intent id is globally unique and this
        // one was retrieved through the tenant's own connected client, so it
        // cannot belong to another tenant. Adding a company filter could only
        // HIDE an existing ledger row (say one booked under a different
        // company_id by an older code path) and turn this guard into a
        // double-credit. A guard reads wider than it writes.
        //
        // `.limit(1)`, not maybeSingle: a second row for one intent (a batch, or
        // an older code path) would make maybeSingle an error, and this guard a
        // permanent 503.
        const { data: already, error: alreadyErr } = await supabase
          .from("payments")
          .select("id")
          .eq("stripe_payment_intent_id", intent.id)
          .limit(1);
        // Nothing else stops the double credit. A discarded error here is read
        // as "not booked yet", and the block below then ADDS the payment to
        // amount_paid a second time and inserts a second ledger row — off a
        // page refresh. Answer 503 so the browser can retry the whole
        // re-entrant action once the read works, rather than credit blind.
        //
        // The decision is made in _shared/portal-payment-credit.ts from plain
        // values and pinned by src/test/edge-money/portal-payment-credit.test.ts:
        // a failed guard read is 503 (never "not booked"); an existing ledger
        // row is a no-op; otherwise credit ONLY the base amount (the surcharge
        // is a processor fee, not invoice credit) and ADD it to what was
        // already paid. That last word is the second regression this pins: an
        // assignment here recorded a $680 invoice part-paid $200 in the office,
        // then paid off in the portal, as $480 paid and "paid" — $200 gone.
        // An invoice already stamped with this intent was credited by the
        // webhook, and is a no-op too.
        const decision = decidePortalCredit({
          intentStatus: intent.status,
          baseAmountCents: Number(intent.metadata?.base_amount_cents) || null,
          intentSource: intent.metadata?.source ?? null,
          intentId: intent.id,
          surchargeCents: Number(intent.metadata?.surcharge_cents) || 0,
          nowIso: new Date().toISOString(),
          invoice,
          alreadyBooked: alreadyErr ? null : (already || []).length > 0,
        });
        if (decision.kind === "guard_unreadable") {
          console.error("[client-portal] duplicate-credit guard failed; refusing to credit", {
            paymentIntentId: intent.id,
            invoiceId: invoice.id,
            error: alreadyErr,
          });
          return json({ error: "Could not confirm this payment; please refresh in a moment" }, decision.httpStatus);
        }
        if (decision.kind === "already_recorded") return json({ status: intent.status, already_recorded: true });
        if (decision.kind === "hold") {
          // IP-01. The homeowner paid an invoice that is not open for payment:
          // an intent minted before the office voided it, or one minted by a
          // server from before the status gate. The money is at Stripe whatever
          // happens here. What must not happen is the old write that turned the
          // VOID invoice into "paid", so the invoice's figures do not move: no
          // status, amount_paid, paid_at or stripe_payment_intent_id. Leaving the
          // intent id off also keeps charge.refunded and payment_failed away
          // from the held invoice.
          const notice = heldPaymentNotice({
            cents: decision.heldCents,
            invoiceStatus: decision.invoiceStatus,
            origin: decision.origin,
            invoiceNumber: invoice.invoice_number,
            invoiceId: invoice.id,
            paidAtUnix: intent.created,
          });
          console.error(
            `[client-portal] PAID AN INVOICE THAT IS ${decision.invoiceStatus.toUpperCase()} -- the money is at Stripe and is NOT applied to the invoice`,
            {
              companyId: portalCompanyId,
              customerId,
              invoiceId: invoice.id,
              paymentIntentId: intent.id,
              heldCents: decision.heldCents,
            },
          );
          // The ledger row is still required: refund_charge refuses a charge
          // with no payments row owned by the tenant, so without it the office
          // could not give this money back. invoice_id is null ON PURPOSE.
          // Linked, a refund would run applyRefundToInvoice against the void
          // invoice, turn it "refunded" and subtract cash that was never applied.
          const { error: heldPayErr } = await supabase.from("payments").insert({
            company_id: invoice.company_id,
            invoice_id: null,
            customer_id: invoice.customer_id,
            amount_cents: intent.amount_received || decision.heldCents,
            net_cents: decision.heldCents,
            fee_cents: Number(intent.metadata?.surcharge_cents) || 0,
            method: intent.payment_method_types?.includes("us_bank_account") ? "ach" : "card",
            status: "succeeded",
            notes: notice.ledgerNote,
            stripe_payment_intent_id: intent.id,
            stripe_charge_id: chargeIdOf(intent),
          });
          // 23505: the webhook booked this charge first. Same reading as below.
          const heldUnrecorded = Boolean(heldPayErr) && heldPayErr!.code !== "23505";
          if (heldPayErr && heldPayErr.code === "23505") {
            console.log(`[client-portal] held payment for charge ${chargeIdOf(intent)} already in the ledger — skipping`);
          } else if (heldPayErr) {
            console.error("[client-portal] HELD PAYMENT NOT IN THE LEDGER — payment row insert failed", {
              invoiceId: invoice.id,
              paymentIntentId: intent.id,
              error: heldPayErr,
            });
          }
          // The one trace on the invoice itself. InvoiceDetail shows notes to the
          // office, and the portal shows them to the homeowner on reload, which
          // tells them not to pay again. The webhook appends the identical line,
          // so whichever of the two writers comes second adds nothing.
          const priorNotes = invoice.notes?.trim();
          if (!(priorNotes && priorNotes.includes(notice.invoiceNote))) {
            const { data: noted, error: noteErr } = await supabase
              .from("invoices")
              .update({ notes: priorNotes ? `${priorNotes}\n${notice.invoiceNote}` : notice.invoiceNote })
              .eq("id", invoice.id)
              .eq("company_id", invoice.company_id)
              .select("id");
            if (noteErr) {
              console.error("[client-portal] could not note the held payment on the invoice", {
                invoiceId: invoice.id,
                paymentIntentId: intent.id,
                error: noteErr,
              });
            } else if (!noted || noted.length === 0) {
              console.error("[client-portal] held-payment note matched NO ROWS", {
                invoiceId: invoice.id,
                companyId: invoice.company_id,
                paymentIntentId: intent.id,
              });
            }
          }
          // No email from here. The webhook tells the office, once per event.
          return json({ status: intent.status, applied: false, recorded: !heldUnrecorded, needs_reconciliation: true });
        }
        if (decision.kind !== "credit") return json({ status: intent.status });
        const baseAmount = decision.creditCents;

        // The result of this write is CHECKED, and so is its row count.
        //
        // If this update fails and nothing looks, `amount_paid` never advances.
        // The invoice keeps showing its full balance, the homeowner sees an
        // unpaid bill for money they have already sent, and paying it again is
        // the obvious thing to do — at which point create_payment_intent
        // recomputes `amount_due - amount_paid` off the same stale row and
        // happily charges the whole amount a SECOND time. The duplicate-credit
        // guard above cannot catch that: it is keyed on the payment intent id,
        // and the second payment is a different intent.
        //
        // COMPARE AND SET on the totals and the stamp that were read (IP-02).
        // stripe-webhook credits this same intent, and it used to be able to
        // land between this UPDATE and the payments insert below, so each writer
        // added the payment once. The patch comes from the shared decision,
        // stamp included, and matches no row if anything moved the invoice.
        const patch = decision.invoicePatch;
        const creditUpdate = supabase
          .from("invoices")
          .update({
            status: patch.status,
            amount_due: patch.amount_due,
            amount_paid: patch.amount_paid,
            paid_at: patch.paid_at,
            stripe_payment_intent_id: patch.stripe_payment_intent_id,
          })
          .eq("id", invoice.id)
          .eq("company_id", invoice.company_id)
          .eq("amount_paid", decision.casFrom.amount_paid)
          .eq("amount_due", decision.casFrom.amount_due);
        if (decision.casFrom.stripe_payment_intent_id) {
          creditUpdate.eq("stripe_payment_intent_id", decision.casFrom.stripe_payment_intent_id);
        } else {
          creditUpdate.is("stripe_payment_intent_id", null);
        }
        const { data: creditRows, error: creditErr } = await creditUpdate.select("id");
        if (creditErr) {
          // The charge already succeeded at Stripe, so be loud: the money and the
          // books have diverged.
          console.error("[client-portal] PAID BUT INVOICE NOT CREDITED — balance is stale and re-payable", {
            companyId: portalCompanyId,
            customerId,
            invoiceId: invoice.id,
            paymentIntentId: intent.id,
            baseAmount,
            error: creditErr,
          });
          // And the payments row must NOT go in. A ledger row for this intent
          // tells the webhook, and this action's own retry, that the invoice has
          // been credited, so both would answer "already recorded" and the
          // invoice would never be credited at all. Writing nothing leaves both
          // free to credit it. See THE INVARIANT in _shared/intent-credit.ts.
          return json({ error: "Could not confirm this payment; please refresh in a moment" }, 503);
        }
        if (!creditRows || creditRows.length === 0) {
          // Something moved the invoice after it was read. If it now carries this
          // intent, the webhook credited it, books its own row and sends the
          // payment emails.
          const { data: after, error: afterErr } = await supabase
            .from("invoices")
            .select("id, stripe_payment_intent_id")
            .eq("id", invoice.id)
            .eq("company_id", invoice.company_id)
            .maybeSingle();
          if (afterErr) {
            console.error("[client-portal] credit matched no row and the invoice could not be read again; nothing written", {
              invoiceId: invoice.id,
              paymentIntentId: intent.id,
              error: afterErr,
            });
            return json({ error: "Could not confirm this payment; please refresh in a moment" }, 503);
          }
          if (after?.stripe_payment_intent_id === intent.id) {
            return json({ status: intent.status, already_recorded: true });
          }
          console.error("[client-portal] credit matched NO ROWS (the invoice changed after it was read); nothing written", {
            companyId: portalCompanyId,
            invoiceId: invoice.id,
            paymentIntentId: intent.id,
          });
          return json({ error: "Could not confirm this payment; please refresh in a moment" }, 503);
        }

        // Portal payments belong in the same ledger the office screens read,
        // otherwise they never show up under Payments. Only now, after the
        // credit above matched a row.
        const { error: payErr } = await supabase.from("payments").insert({
          company_id: invoice.company_id,
          invoice_id: invoice.id,
          customer_id: invoice.customer_id,
          amount_cents: intent.amount_received || decision.ledger.amount_cents,
          net_cents: decision.ledger.net_cents,
          fee_cents: decision.ledger.fee_cents,
          method: intent.payment_method_types?.includes("us_bank_account") ? "ach" : "card",
          status: "succeeded",
          notes: "Paid by client in the customer portal",
          stripe_payment_intent_id: decision.ledger.stripe_payment_intent_id,
          // stripe-webhook's payment_intent.succeeded writes this same row for
          // this same money, and its own comment records why the two could
          // previously both land: "client-portal's confirm_payment writes its
          // payments row with no stripe_charge_id, so the unique index cannot
          // see it", leaving nothing but a read between the two. Setting it puts
          // payments_stripe_charge_uk — UNIQUE (company_id, stripe_charge_id)
          // WHERE NOT NULL — across this pair as well, so a race that beats the
          // read is stopped by the database instead of double-counting the cash.
          stripe_charge_id: chargeIdOf(intent),
        });
        // 23505 is the constraint doing its job — the webhook banked this
        // charge first — so it is NOT a reconciliation failure and must not be
        // reported as one. Only a real insert failure counts below.
        const payUnrecorded = Boolean(payErr) && payErr!.code !== "23505";
        if (payErr && payErr.code === "23505") {
          console.log(`[client-portal] payment for charge ${chargeIdOf(intent)} already in the ledger — skipping`);
        } else if (payErr) console.error("[client-portal] payment row insert failed", payErr);

        // The receipt the tenant's "Send email receipts to clients" promises,
        // and the office's notification. Only the webhook ever sent them, and
        // only for a credit it made; this action credits nearly every card
        // payment first, so the webhook finds it recorded and a portal payment
        // got neither. Sent from here only because this credit matched a row
        // (every path above that did not has returned), so the webhook and a
        // refresh of this action, which both find it recorded, send nothing.
        await sendPaymentEmails(supabase, "client-portal confirm_payment", {
          companyId: invoice.company_id,
          amountPaidCents: baseAmount,
          paymentType: "invoice_payment",
          reference: invoice.invoice_number ? `Invoice #${invoice.invoice_number}` : null,
          customerId: invoice.customer_id,
          customerEmailFallback: null,
        });
        // Tell the caller the truth about what got written. The charge stands
        // and the invoice is credited, so this is not an error response. The
        // webhook finds the stamp and writes the missing row.
        if (payUnrecorded) {
          return json({ status: intent.status, recorded: false, needs_reconciliation: true });
        }
      }
      return json({ status: intent.status });
    }

    // ── QUOTES ──
    if (action === "list_quotes") {
      const { data, error } = await supabase
        .from("quotes")
        // quote_number: the card shows the number the email and the office use (QT-23).
        .select("id, quote_number, subject, status, amount_total, created_at, sent_at, location:locations(name, address, city, state, zip)")
        .eq("customer_id", customerId)
        .eq("company_id", portalCompanyId)
        // A draft is the office still working on it, and it was listed here, so
        // a homeowner could read, open and decline a price nobody had decided to
        // send them (QT-08). Every other status is listed. The array is a literal
        // so schema:audit checks it against quote_status; it must equal
        // PORTAL_QUOTE_LISTED_STATUSES in _shared/portal-quote-answer.ts, and
        // portal-quote-answer-wiring.test.ts holds it to that.
        .in("status", ["sent", "viewed", "approved", "declined", "expired", "converted"])
        .order("created_at", { ascending: false })
        .limit(100);
      // An empty list here reads as "you have nothing to decide on", and a quote
      // the customer never sees is a job that quietly never happens. Report the
      // failure rather than serve silence that looks like an answer.
      if (error) {
        console.error("[client-portal] quote list failed", { companyId: portalCompanyId, customerId, error });
        return json({ error: "Could not load your quotes; please try again" }, 503);
      }
      return json({ quotes: data || [] });
    }

    // Lets a customer say no. `declined` was in the enum with nothing setting
    // it, so the only outcomes were "approved" or silence -- and silence is
    // indistinguishable from not having looked, so the office keeps chasing a
    // job the customer already decided against.
    if (action === "decline_quote") {
      const { quote_id, reason } = body as { quote_id?: string; reason?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);

      const { data: quote, error: quoteErr } = await supabase
        .from("quotes")
        // quote_number and deposit_paid_cents feed the deposit read below, and
        // deposit_paid_cents is also what the write compares against.
        // created_at bounds the deposit intent read (QT-02 review).
        .select("id, status, quote_number, deposit_paid_cents, created_at")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      // The status rule below runs off this row. It fails CLOSED — a null row
      // 404s before the rule is reached, so a failed read can never decline a
      // converted quote — but a 404 tells the customer the quote they are
      // looking at does not exist, and the entire point of this action is to
      // let them answer so the office stops chasing them. Make it retryable.
      if (quoteErr) {
        console.error("[client-portal] quote read failed; not recording a decline", {
          companyId: portalCompanyId, customerId, quoteId: quote_id, error: quoteErr,
        });
        return json({ error: "Could not record your response; please try again" }, 503);
      }
      if (!quote) return json({ error: "Quote not found" }, 404);

      // Only a sent or viewed quote can be declined (QT-08). The old gate
      // refused converted, approved and expired only, so a DRAFT the homeowner
      // was never sent could be declined through this action. A draft answers
      // as a quote that does not exist, as get_quote now does; declining an
      // already-declined quote is a no-op; anything else is closed, and
      // declining a converted quote would orphan the job made from it.
      const decision = portalQuoteAnswer(quote.status, "decline");
      if (decision.kind === "hidden") return json({ error: "Quote not found" }, 404);
      if (decision.kind === "already") return json({ ok: true, status: "declined" });
      if (decision.kind === "refused") {
        return json(
          { error: "This quote can no longer be declined. Please contact us.", code: decision.code, status: decision.status },
          409,
        );
      }

      // Not while deposit money is on the quote. Declining leaves it there:
      // nothing refunds it, the office refuses a deposit on a declined quote,
      // and a bank deposit that settles afterwards would never approve the
      // quote. Read exactly as get_quote reads it, so the page's figures and
      // this refusal cannot disagree. The homeowner is told to contact the
      // company, which handles the refund.
      const deposit = await readPortalQuoteDeposit(quote, { companyId: portalCompanyId, customerId });
      if (!deposit) return json({ error: "Could not record your response; please try again" }, 503);
      if (portalQuoteDepositOnFile(deposit.reconciled.paidCents, deposit.heldCents)) {
        return json({
          error: "A deposit has been paid on this quote, so it can't be declined online. Please contact us to cancel it.",
          code: "deposit_on_file",
        }, 409);
      }

      // Nor while a deposit form for this quote can still be paid (QT-02
      // review). A deposit intent minted while the quote was open never expires,
      // and a form left open in another tab confirms straight with Stripe, so a
      // declined quote could still be paid and the deposit recorded on it. A
      // deposit already moving refuses the decline as a deposit on file does;
      // an open form is cancelled first, and the decline is written only once
      // every cancel went through. A form confirmed in the moment between the
      // list and its cancel refuses the cancel, and the retry then sees it
      // moving and answers deposit_on_file.
      const { data: declineCust, error: declineCustErr } = await supabase
        .from("customers")
        .select("email")
        .eq("id", customerId)
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      if (declineCustErr) {
        console.error("[client-portal] customer read failed; not recording a decline", {
          companyId: portalCompanyId, customerId, quoteId: quote_id, error: declineCustErr,
        });
        return json({ error: "Could not record your response; please try again" }, 503);
      }
      // A company with no connected Stripe account cannot have minted a portal
      // deposit form, and a decline must not answer "not set up to accept
      // online payments", so there is nothing to read or cancel there.
      let declineStripe: Stripe | null = null;
      try {
        declineStripe = await getStripe(portalCompanyId);
      } catch (e) {
        if (!(e instanceof ConnectNotReadyError)) throw e;
        console.log("[client-portal] no connected Stripe account; no deposit forms to cancel before a decline", {
          companyId: portalCompanyId, quoteId: quote_id, code: e.code,
        });
      }
      if (declineStripe) {
        const depositIntents = await listPortalQuoteDepositIntents(declineStripe, quote, { email: declineCust?.email ?? null });
        if (!depositIntents) return json({ error: "Could not record your response; please try again" }, 503);
        const succeededDepositIds = portalDepositSucceededIntentIds(quote.id, depositIntents);
        const bookedDeposits = succeededDepositIds.length > 0
          ? await readBookedDepositIntentIds(succeededDepositIds, portalCompanyId)
          : new Set<string>();
        if (!bookedDeposits) return json({ error: "Could not record your response; please try again" }, 503);
        const onDecline = portalDepositIntentsOnDecline(quote.id, depositIntents, bookedDeposits);
        if (!onDecline) return json({ error: "Could not record your response; please try again" }, 503);
        if (onDecline.blocked) {
          return json({
            error: "A deposit has been paid on this quote, so it can't be declined online. Please contact us to cancel it.",
            code: "deposit_on_file",
          }, 409);
        }
        for (const intentId of onDecline.toCancel) {
          try {
            await declineStripe.paymentIntents.cancel(intentId, { cancellation_reason: "abandoned" });
            console.log("[client-portal] cancelled an open deposit form before a decline", {
              companyId: portalCompanyId, quoteId: quote.id, paymentIntentId: intentId,
            });
          } catch (e) {
            console.error("[client-portal] could not cancel an open deposit form; not recording the decline", {
              companyId: portalCompanyId, quoteId: quote.id, paymentIntentId: intentId,
              error: e instanceof Error ? e.message : String(e),
            });
            return json({ error: "Could not record your response; please try again" }, 503);
          }
        }
      }

      // COMPARE AND SET on what was read. The write was fenced on the id and
      // customer only, so an office change between the read and this write
      // (converting the quote, say) was overwritten with "declined".
      //
      // The deposit fence compares against the ledger value READ, not a literal
      // 0. Every writer of deposit_paid_cents only adds, so a deposit credited
      // since the read still matches no row. But the column is never decremented
      // on a refund, and reconcileDepositPaid lets the refunded invoices win, so
      // a quote whose deposit was refunded reads paid 0 above with a non-zero
      // ledger; a literal 0 would refuse its decline as "changed" for ever.
      //
      // A hold placed between the hold read and this write is not fenced:
      // place_quote_deposit_hold does not touch the quote row. That window is
      // milliseconds wide and needs a bank deposit confirmed in another tab at
      // the same instant; closing it would take an RPC and a migration.
      const { data: declined, error } = await supabase
        .from("quotes")
        .update({
          status: "declined",
          declined_at: new Date().toISOString(),
          decline_reason: reason?.slice(0, 500) || null,
        })
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .eq("company_id", portalCompanyId)
        .in("status", ["sent", "viewed"])
        .eq("deposit_paid_cents", quote.deposit_paid_cents)
        .select("id");

      if (error) {
        console.error("[client-portal] decline failed", {
          companyId: portalCompanyId, customerId, quoteId: quote_id, error,
        });
        return json({ error: "Could not record your response; please try again" }, 503);
      }
      if (!declined || declined.length === 0) {
        return json({ error: "This quote changed while you were answering. Please reload it.", code: "quote_changed" }, 409);
      }
      return json({ ok: true, status: "declined" });
    }

    // Lets a customer say yes (QT-17). The email and text a quote goes out with
    // tell the homeowner the link lets them approve it, and there was no way to:
    // only a paid deposit ever moved a quote to approved, so a quote with no
    // deposit could never be approved by the person it was sent to.
    //
    // Product defaults, recorded here and in the commit:
    //   - approve is offered on any sent or viewed quote, even with a deposit
    //     still outstanding; that deposit stays payable, because approved is
    //     open for deposits (quote-deposit-open.ts). No deposit is read here: a
    //     deposit on file is no reason to refuse a yes;
    //   - a declined, expired or converted quote cannot be approved online;
    //   - approval is a confirmed click recorded by approved_at. There is no
    //     e-signature, and valid_until is not enforced, as nothing else
    //     enforces it;
    //   - the office is not notified; decline_quote never notified either.
    if (action === "approve_quote") {
      const { quote_id } = body as { quote_id?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);

      const { data: quote, error: quoteErr } = await supabase
        .from("quotes")
        .select("id, status")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      // Retryable, for the same reason as decline_quote: a 404 would tell the
      // homeowner the quote they are reading does not exist.
      if (quoteErr) {
        console.error("[client-portal] quote read failed; not recording an approval", {
          companyId: portalCompanyId, customerId, quoteId: quote_id, error: quoteErr,
        });
        return json({ error: "Could not record your response; please try again" }, 503);
      }
      if (!quote) return json({ error: "Quote not found" }, 404);

      const decision = portalQuoteAnswer(quote.status, "approve");
      if (decision.kind === "hidden") return json({ error: "Quote not found" }, 404);
      if (decision.kind === "already") return json({ ok: true, status: "approved" });
      if (decision.kind === "refused") {
        return json(
          { error: "This quote can no longer be approved online. Please contact us.", code: decision.code, status: decision.status },
          409,
        );
      }

      // Compare and set on the status read, as decline_quote does, so an office
      // change made since the read is never overwritten.
      const { data: approved, error } = await supabase
        .from("quotes")
        .update({ status: "approved", approved_at: new Date().toISOString() })
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .eq("company_id", portalCompanyId)
        .in("status", ["sent", "viewed"])
        .select("id");
      if (error) {
        console.error("[client-portal] approve failed", {
          companyId: portalCompanyId, customerId, quoteId: quote_id, error,
        });
        return json({ error: "Could not record your response; please try again" }, 503);
      }
      if (!approved || approved.length === 0) {
        return json({ error: "This quote changed while you were answering. Please reload it.", code: "quote_changed" }, 409);
      }
      return json({ ok: true, status: "approved" });
    }

    if (action === "get_quote") {
      const { quote_id } = body as { quote_id?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);
      const { data: quote, error: quoteErr } = await supabase
        .from("quotes")
        // The columns a homeowner may read, by name. This was `*`, which under
        // the service role sent the office's internal_notes, created_by,
        // decline_reason and the tenant and work-order ids to anyone holding the
        // link (QT-07). Everything the view update, the deposit arithmetic below
        // and the page read is here; portal-document-columns.test.ts pins it.
        .select("id, quote_number, subject, status, notes, contract_text, amount_total, subtotal_cents, tax_cents, discount_amount, tax_rate, deposit_mode, deposit_type, deposit_value, deposit_paid_cents, valid_until, sent_at, viewed_at, approved_at, declined_at, converted_at, created_at, quote_line_items(id, description, quantity, unit_amount, amount, taxable, sort_order)")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      // This row feeds the deposit arithmetic at the bottom of this action —
      // amount_total, deposit_type, deposit_value and deposit_paid_cents all
      // come off it, and the result is the figure the homeowner is asked to pay.
      // A failed read must become neither a 404 nor a number.
      if (quoteErr) {
        console.error("[client-portal] quote read failed", {
          companyId: portalCompanyId, customerId, quoteId: quote_id, error: quoteErr,
        });
        return json({ error: "Could not load this quote; please try again" }, 503);
      }
      if (!quote) return json({ error: "Quote not found" }, 404);
      // A draft is the office still working on it (QT-08). list_quotes never
      // shows one, so opening it by id must look exactly like a quote that does
      // not exist, and it is judged before the view is recorded and before the
      // deposit reads below, so it costs nothing.
      if (portalQuoteHidden(quote.status)) return json({ error: "Quote not found" }, 404);

      // Record that the customer opened it. `viewed` existed in the quote_status
      // enum from the start with nothing ever setting it, so the office had no
      // way to tell an ignored quote from an unopened one -- which is exactly
      // the signal that decides whether to follow up.
      //
      // Only advances from `sent`: a quote already approved, declined or
      // converted must not slide backwards because someone re-opened the link.
      if (quote.status === "sent") {
        const viewedAt = new Date().toISOString();
        const { error: viewErr } = await supabase
          .from("quotes")
          .update({ status: "viewed", viewed_at: viewedAt })
          .eq("id", quote_id)
          .eq("customer_id", customerId)
          .eq("status", "sent");
        // Non-fatal: failing to record a view must never stop the customer
        // reading their own quote.
        if (viewErr) console.warn("[client-portal] could not mark quote viewed", viewErr.message);
        else {
          // Patch BOTH fields on the outgoing copy. Setting only `status` made
          // the response self-contradictory -- status "viewed" alongside a null
          // viewed_at -- even though the row itself was correct.
          quote.status = "viewed";
          quote.viewed_at = viewedAt;
        }
      }
      // Compute deposit required + already paid
      const depositRequiredCents = requiredDepositCents(quote) ?? 0;
      // What is paid, reconciled across the deposit invoices and the ledger, and
      // what is DEBITED BUT NOT SETTLED. readPortalQuoteDeposit is the one read
      // decline_quote uses too, so the figures shown here and the rule that
      // refuses a decline with money on file cannot disagree.
      //
      // depositPaidCents is SUBTRACTED from what the quote asks for, so a failed
      // read must never become zero: that tells a homeowner who already paid
      // their deposit that the full amount is still outstanding. Refuse to
      // quote a figure we cannot stand behind.
      const deposit = await readPortalQuoteDeposit(quote, { companyId: portalCompanyId, customerId });
      if (!deposit) {
        return json({ error: "Could not load this quote's deposit status; please try again" }, 503);
      }
      const depositHeldCents = deposit.heldCents;
      // Was `Math.max(sum(amount_paid), quotes.deposit_paid_cents)`. The ledger
      // half of that max only ever goes UP — all four writers of
      // deposit_paid_cents are `+` and nothing decrements — so after a refund it
      // was the larger AND the wrong one, and this screen told a homeowner whose
      // deposit had been given back that it was still paid in full. MEASURED on
      // the volume tenant, quote #900101: deposit invoice at amount_paid 0 /
      // status refunded, this action still answered paid_cents 10000,
      // remaining_cents 0. reconcileDepositPaid() lets the invoices win when one
      // of them records a refund, and keeps the max() everywhere else.
      const depositReconciled = deposit.reconciled;
      const depositPaidCents = depositReconciled.paidCents;
      if (depositReconciled.refundSeen && depositReconciled.ledgerAheadCents > 0) {
        console.error("[client-portal] STALE DEPOSIT LEDGER on get_quote: a refund is recorded against this quote's deposit invoices but quotes.deposit_paid_cents was never decremented", {
          companyId: portalCompanyId, customerId, quoteId: quote.id,
          ledgerPaidCents: depositReconciled.ledgerPaidCents,
          invoicePaidCents: depositReconciled.invoicePaidCents,
        });
      }
      const { data: customer, error: quoteCustomerErr } = await supabase
        .from("customers")
        .select("name, business_name, email, phone, address, city, state, zip")
        .eq("id", customerId)
        .maybeSingle();
      // Display only — the quote-to block. The deposit figures above are already
      // computed and none of them touch this row.
      if (quoteCustomerErr) console.warn("[client-portal] quote customer read failed", quoteCustomerErr.message);
      return json({
        quote,
        customer,
        deposit: {
          required_cents: depositRequiredCents,
          paid_cents: depositPaidCents,
          // Reported separately from paid_cents on purpose. It is NOT paid —
          // the bank can still return it — so it must not be added to a figure
          // the rest of the app treats as money received. It only reduces what
          // is offered for collection.
          in_flight_cents: depositHeldCents,
          remaining_cents: Math.max(0, depositRequiredCents - depositPaidCents - depositHeldCents),
        },
      });
    }

    // ── CREATE DEPOSIT PAYMENT INTENT (for a quote) ──
    if (action === "create_deposit_payment_intent") {
      // getStripe() used to be the FIRST line of this action, before any guard
      // ran. It resolves the tenant's Connect account and throws
      // ConnectNotReadyError when charges are disabled — so on a tenant that has
      // not finished onboarding, EVERY call died with "This company is not set
      // up to accept online payments yet" and the deposit guards below were
      // unreachable. MEASURED on the volume tenant: an in-flight deposit could
      // not be shown to refuse here, because the refusal never got that far.
      //
      // Reaching for a payment processor before deciding whether this payment is
      // allowed at all is the wrong order regardless of what it hides. The
      // arithmetic first; Stripe only once there is something to charge.
      const { quote_id, save_method, payment_method_type } = body as { quote_id?: string; save_method?: boolean; payment_method_type?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);
      const { data: quote, error: quoteErr } = await supabase
        .from("quotes")
        // status decides whether a deposit may be taken at all (QT-02).
        .select("id, quote_number, customer_id, status, amount_total, deposit_mode, deposit_type, deposit_value, deposit_paid_cents")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      // Everything below turns this row into an amount to charge a card. A
      // failed read that reads as "Quote not found" is at least harmless; a
      // failed read that reaches the arithmetic is not. Separate them.
      if (quoteErr) {
        console.error("[client-portal] quote lookup failed; refusing to create a payment intent", {
          customerId, quoteId: quote_id, error: quoteErr,
        });
        return json({ error: "Could not load this quote; please try again" }, 503);
      }
      if (!quote) return json({ error: "Quote not found" }, 404);
      // The quote's status first, before any arithmetic and before Stripe
      // (QT-02). This judged money only, so a quote the homeowner had declined,
      // an archived one, a draft and a converted one all got a live deposit
      // intent. A draft answers as a quote that does not exist. Converted is
      // closed too: the job's invoice is where that money is billed now, and a
      // deposit paid after it exists is credited by no invoice.
      const depositStanding = portalQuoteDepositStanding(quote.status);
      if (depositStanding.kind === "hidden") return json({ error: "Quote not found" }, 404);
      if (depositStanding.kind === "closed") {
        return json({
          error: "This quote is no longer open, so no deposit can be paid on it. Please contact us.",
          code: "quote_not_payable",
          status: depositStanding.status,
        }, 409);
      }
      // A job made from this quote that has already been invoiced (QT-02). A
      // deposit is credited only by an invoice created after it, so one paid now
      // would come off no invoice and the homeowner would pay that money twice.
      // Status cannot tell: an approved or sent quote can have a job without
      // being converted. Trashed jobs are not excluded, because their invoices
      // still bill. See _shared/quote-deposit-open.ts.
      /* soft-delete-ok: a trashed job made from this quote can still have a live invoice that billed its work */
      const { data: quoteJobs, error: quoteJobsErr } = await supabase
        .from("jobs")
        .select("id")
        .eq("quote_id", quote.id)
        .eq("company_id", portalCompanyId);
      if (quoteJobsErr) {
        console.error("[client-portal] quote's job lookup failed; refusing to create a deposit intent", {
          companyId: portalCompanyId, customerId, quoteId: quote.id, error: quoteJobsErr,
        });
        return json({ error: "Could not load this quote; please try again" }, 503);
      }
      if (quoteJobs && quoteJobs.length > 0) {
        const jobIds = quoteJobs.map((j: { id: string }) => j.id);
        const { data: jobInvoices, error: jobInvoicesErr } = await supabase
          .from("invoices")
          .select("status")
          .in("job_id", jobIds)
          .eq("company_id", portalCompanyId);
        if (jobInvoicesErr) {
          console.error("[client-portal] quote's job invoice lookup failed; refusing to create a deposit intent", {
            companyId: portalCompanyId, customerId, quoteId: quote.id, error: jobInvoicesErr,
          });
          return json({ error: "Could not load this quote; please try again" }, 503);
        }
        if (depositBilledOnJobInvoice((jobInvoices || []).map((i: { status: string | null }) => i.status))) {
          return json({
            error: "Work on this quote has already been invoiced, so no deposit is due here. Anything owed is on that invoice.",
            code: "quote_deposit_billed_on_invoice",
          }, 409);
        }
      }
      // Never more than the quote total, whatever deposit was typed.
      const required = requiredDepositCents(quote);
      if (required === null) return json({ error: "No deposit required for this quote" }, 400);
      const idPrefix = quote.id.slice(0, 8).toUpperCase();
      // Read every deposit invoice for this customer and let
      // depositDescriptionMatcher decide, instead of an ILIKE that could only
      // ever find this function's own `Deposit for Quote <idPrefix>`.
      const matchesThisQuote = depositDescriptionMatcher(quote.id, quote.quote_number);
      const { data: depInv, error: depInvErr } = await supabase
        .from("invoices")
        // `status` is new and load-bearing: it is the only field on these rows
        // that records money going BACK to the customer, and the reconciliation
        // below needs it to tell a refund from a lost ledger credit.
        .select("amount_paid, status, description")
        .eq("company_id", portalCompanyId)
        .eq("customer_id", customerId)
        .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
      // `paid` is subtracted from `required`, and the difference is the amount
      // this endpoint is about to charge a card. A discarded error sums to zero,
      // walks past the "Deposit already paid" guard, and bills the homeowner
      // their deposit a SECOND time. There is no safe amount to charge when the
      // prior-payments read failed, so charge nothing.
      if (depInvErr) {
        console.error("[client-portal] prior-deposit lookup failed; refusing to create a payment intent", {
          customerId, quoteId: quote.id, error: depInvErr,
        });
        return json({ error: "Could not confirm what has already been paid; please try again" }, 503);
      }
      const matchedDepositInvoices = (depInv || [])
        .filter((i: { description: string | null }) => matchesThisQuote(i.description)) as DepositInvoiceRow[];
      // That filter is the whole point. This function writes
      // `Deposit for Quote <idPrefix>`; the office writes
      // `Deposit for Quote #<idPrefix>` and the Stripe-checkout webhook writes
      // `Deposit for Quote #<quote_number>`, which shares no substring with the
      // id at all. The old ILIKE could not see the webhook's, so a homeowner
      // who had already paid their deposit could open the portal and be charged
      // it a second time by a guard that was looking in the wrong place. This
      // is the same double-charge as the failed-read case above, arriving via a
      // read that succeeded and returned the wrong answer.
      //
      // quotes.deposit_paid_cents is the ledger the rest of the app treats as
      // authoritative (QuoteDetail, JobDetail, InvoiceCreate all read it).
      //
      // This was `Math.max(paidFromInvoices, paidFromQuote)`, justified as "can
      // only ever REDUCE what is charged". True for a LOST ledger credit, and
      // exactly wrong for a REFUND — the one direction the ledger never moves,
      // because all four writers of deposit_paid_cents are `+`. MEASURED on the
      // volume tenant, quote #900101: with the deposit invoice refunded to
      // amount_paid 0 the stale ledger still won and this endpoint answered
      // "Deposit already paid" to a homeowner who had been refunded and now
      // genuinely owed the deposit. reconcileDepositPaid() keeps the max()
      // except when a matched deposit invoice records a refund.
      const reconciled = reconcileDepositPaid(quote.deposit_paid_cents, matchedDepositInvoices);
      const paidFromInvoices = reconciled.invoicePaidCents;
      const paid = reconciled.paidCents;
      if (reconciled.refundSeen && reconciled.ledgerAheadCents > 0) {
        console.error("[client-portal] STALE DEPOSIT LEDGER: a refund is recorded against this quote's deposit invoices but quotes.deposit_paid_cents was never decremented", {
          companyId: portalCompanyId, customerId, quoteId: quote.id,
          ledgerPaidCents: reconciled.ledgerPaidCents, invoicePaidCents: reconciled.invoicePaidCents,
        });
      }

      // ── The third term: money already DEBITED and still clearing ──
      //
      // `paid` above can only ever see SETTLED money. An ACH deposit the same
      // homeowner authorised ten minutes ago — through this endpoint, or
      // through a checkout the office sent them — has left their bank and
      // appears in neither of the two records `paid` is built from. Charging
      // `required - paid` at that moment charges the deposit a second time.
      //
      // A failed read is NOT treated as "nothing is clearing". There is no safe
      // amount to charge when we could not find out, so charge nothing — the
      // same refusal this endpoint already makes for the prior-invoice read.
      const held = await depositHoldCents(quote.id, portalCompanyId);
      if (held === null) {
        return json({ error: "Could not confirm what has already been paid; please try again" }, 503);
      }
      const remaining = Math.max(0, required - paid - held);
      if (remaining <= 0) {
        // SETTLED money first. `remaining` is 0 whenever paid + held >= required,
        // so this used to tell a homeowner whose deposit had fully LANDED that
        // their payment was "still clearing" — for up to the 14 days a hold
        // lives — whenever any hold was still on the row. The identical ordering
        // bug is in collect-deposit's refuseIfNothingRemains and is fixed there
        // too; both now test "is it already covered by money that arrived?"
        // before "is something in flight?".
        if (paid >= required) {
          return json({
            error: "Deposit already paid",
            code: "deposit_already_paid",
            required_cents: required,
            paid_cents: paid,
            in_flight_cents: held,
          }, 400);
        }
        if (held > 0) {
          // A distinct message and a distinct code, because this is not the
          // same fact as "already paid" and the homeowner must not be told
          // their money has landed when it has not. It is also RECOVERABLE:
          // if the bank returns the debit the hold is released and this quote
          // becomes payable again.
          return json({
            error: "A bank payment for this deposit is still clearing. Nothing more is owed until it lands — if it is returned, you will be able to pay again.",
            code: "deposit_payment_in_flight",
            required_cents: required,
            paid_cents: paid,
            in_flight_cents: held,
          }, 409);
        }
        return json({ error: "Deposit already paid" }, 400);
      }

      // NOW Stripe is needed — there is a real amount to charge, and every
      // guard above has already had its say.
      const stripe = await getStripe(portalCompanyId);

      const { data: cust, error: custErr } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customerId)
        .single();
      // Last read in the charge path, and it fails OPEN. Unbound, `cust` is
      // undefined, the `cust?.email` ternary below skips the lookup of the
      // customer's existing Stripe record, and the `||` falls straight through
      // to creating a brand-new nameless one — on the tenant's connected
      // account, with a real deposit charged against it and, with save_method
      // on, the homeowner's card saved to it. A failed read choosing the
      // permissive branch is the whole bug class; refuse instead.
      if (custErr) {
        console.error("[client-portal] customer read failed; refusing to create a deposit intent", {
          companyId: portalCompanyId, customerId, quoteId: quote.id, error: custErr,
        });
        return json({ error: "Could not start this payment; please try again" }, 503);
      }
      // The homeowner's own Stripe customer, not the first for the email
      // (IP-46), and only one decline_quote's listing reads, so a declined
      // quote's open deposit form is always found and cancelled (QT-02). See
      // portalDepositStripeCustomer and listPortalQuoteDepositIntents.
      const owned = await resolvePortalStripeCustomers(stripe, {
        companyId: portalCompanyId, customerId, email: cust?.email || null,
      });
      if (!owned) return json({ error: "Could not start this payment; please try again" }, 503);
      const stripeCustomerId = portalDepositStripeCustomer(owned, Boolean(cust?.email))
        || (await stripe.customers.create({ name: cust?.name, email: cust?.email || undefined, metadata: { customer_id: customerId } })).id;

      // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
      // Scoped by company_id, and the default is 0.
      //
      // This filtered `.eq("id", 1)`. company_settings.id is a uuid generated
      // from company_id, so Postgres answered 22P02 "invalid input syntax for
      // type uuid" — and the error was destructured away and never checked, so
      // `data` came back null and the `?? 3` fallback took over. The result: a
      // 3% card surcharge applied to every customer of every tenant, including
      // tenants who had deliberately configured none. Charging people money
      // because a query silently failed is the worst kind of default, so the
      // fallback is 0 now: no configured surcharge means no surcharge.
      const { data: ccSettings2, error: ccSettings2Err } = await supabase
        .from("company_settings")
        .select("cc_surcharge_pct")
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      if (ccSettings2Err) console.error("[client-portal] surcharge lookup failed:", ccSettings2Err);
      const CC_SURCHARGE_PCT = Number(ccSettings2?.cc_surcharge_pct ?? 0) / 100;
      const method = payment_method_type === "us_bank_account" ? "us_bank_account" : "card";
      const surchargeCents = method === "card" ? Math.round(remaining * CC_SURCHARGE_PCT) : 0;
      const chargeAmount = remaining + surchargeCents;

      // ── ONE INTENT PER (QUOTE, AMOUNT, METHOD) — the authorisation window ──
      //
      // quote_deposit_holds closes the SETTLEMENT window. It never closed this
      // one. Every call here used to MINT A NEW PaymentIntent, and its
      // client_secret then stays live indefinitely: the homeowner opens the
      // deposit page twice, gets two intents for the same outstanding deposit,
      // and confirms both. invoices_stripe_pi_uk is UNIQUE per INTENT, not per
      // quote, so both settle into two paid invoices and two ledger credits.
      // That repro needs no race at all.
      //
      // An idempotency key keyed on what the intent IS — this quote, this
      // outstanding amount, this method — makes the second page load return the
      // FIRST intent instead of a second one. It is the same device
      // collect-deposit already uses on its checkout session
      // (`quote-deposit-${quote_id}-${chargeCents}-${...}`), for the same
      // reason.
      //
      // `remaining` is in the key deliberately, not `chargeAmount`: it is the
      // figure the guards above computed and the one that changes when part of
      // the deposit is paid elsewhere. A genuinely different outstanding balance
      // IS a different intent and must get its own.
      //
      // Stripe expires idempotency keys after 24h, so this bounds the window
      // rather than closing it for ever — which is why the CAPTURE side is
      // re-validated as well (confirm_deposit_payment below, and
      // stripe-webhook's payment_intent.succeeded). Belt and braces: this stops
      // the second intent existing, and that catches it if one does.
      //
      // The key is now a HASH OF THESE PARAMS rather than of the three values
      // (quote, remaining, method) the params were assumed to be a function of —
      // see paramsFingerprint for the 500 that assumption produced. The params
      // object is built first, once, so the thing hashed and the thing sent
      // cannot drift apart.
      const intentParams = {
        amount: chargeAmount,
        currency: "usd",
        customer: stripeCustomerId,
        payment_method_types: [method],
        // A bank account verifies instantly or is not offered (QT-11). A bank
        // deposit left waiting on microdeposits stays live, nothing on this path
        // cancels it, and a homeowner who then paid by card would be debited
        // twice. Undefined for card, so card params and their key are unchanged.
        payment_method_options: portalBankPaymentOptions(method),
        setup_future_usage: save_method ? "off_session" as const : undefined,
        metadata: {
          quote_id: quote.id,
          customer_id: customerId,
          source: "client_portal_deposit",
          type: "quote_deposit",
          base_amount_cents: String(remaining),
          surcharge_cents: String(surchargeCents),
          // What was outstanding when this intent was minted. When a capture
          // later turns out to have over-run, this is the number that says
          // whether the authorisation guard saw the money or not.
          outstanding_deposit_cents_at_auth: String(remaining),
        },
        description: `Deposit for Quote #${idPrefix}`,
      };
      const depositIntentKey = `portal-deposit-pi-${quote.id}-${await paramsFingerprint(intentParams)}`;

      // ── THE HOMEOWNER MUST NEVER BE LEFT WITHOUT AN ANSWER ──
      //
      // ClientPortal.tsx renders "Preparing secure payment..." for as long as
      // clientSecret is null and its .catch only fires a toast, so ANY failure
      // here is an eternal spinner: the customer cannot tell whether their money
      // moved. That is worse than an error, so this path has two rules.
      //
      // 1. An idempotency conflict is retried WITHOUT the key. With the params
      //    hashed this should now be unreachable, so reaching it means something
      //    is wrong with the fingerprint itself — log it as an error and still
      //    hand the customer a working intent. The cost of the retry is a
      //    possible second intent for one quote, which BOTH capture-side
      //    re-validations already judge and record; the cost of not retrying is
      //    a customer who can never pay.
      // 2. Anything else answers with a message a homeowner can read and a code
      //    the client can branch on, not Stripe's raw internals. The old
      //    behaviour leaked "Keys for idempotent requests can only be used with
      //    the same parameters..." straight to a pool company's customer.
      let intent: Stripe.PaymentIntent;
      try {
        intent = await stripe.paymentIntents.create(intentParams, { idempotencyKey: depositIntentKey });
        intent = await remintCancelledDepositReplay(stripe, intent, intentParams, depositIntentKey, {
          companyId: portalCompanyId, customerId, quoteId: quote.id,
        });
      } catch (e) {
        if (isIdempotencyConflict(e)) {
          console.error("[client-portal] deposit intent idempotency key collided even though it is derived from the params; retrying without it", {
            companyId: portalCompanyId, customerId, quoteId: quote.id, key: depositIntentKey,
            error: e instanceof Error ? e.message : String(e),
          });
          intent = await stripe.paymentIntents.create(intentParams);
        } else if (method === "us_bank_account" && stripeRefusedPaymentMethodType(e)) {
          // Bank is the deposit default, and most connected accounts cannot take
          // it. The page offers card for the rest of the session (QT-11).
          console.warn("[client-portal] bank payments are not available on this connected account; the portal offers card", {
            companyId: portalCompanyId, customerId, quoteId: quote.id,
            error: e instanceof Error ? e.message : String(e),
          });
          return json({
            error: "Bank payments aren't available online yet. Please pay by card.",
            code: "payment_method_unavailable",
            method: "us_bank_account",
          }, 409);
        } else {
          console.error("[client-portal] could not create the deposit payment intent", {
            companyId: portalCompanyId, customerId, quoteId: quote.id, chargeAmount,
            error: e instanceof Error ? e.message : String(e),
          });
          return json({
            error: "We could not start this payment. Please try again in a moment.",
            code: "deposit_intent_failed",
          }, 502);
        }
      }
      return json({
        client_secret: intent.client_secret,
        payment_intent_id: intent.id,
        amount: remaining,
        base_amount_cents: remaining,
        surcharge_cents: surchargeCents,
        surcharge_pct: CC_SURCHARGE_PCT * 100,
        total_amount_cents: chargeAmount,
      });
    }

    // ── CONFIRM DEPOSIT PAYMENT — record as a paid invoice ──
    if (action === "confirm_deposit_payment") {
      const stripe = await getStripe(portalCompanyId);
      const { payment_intent_id } = body as { payment_intent_id?: string };
      if (!payment_intent_id) return json({ error: "payment_intent_id required" }, 400);
      const intent = await stripe.paymentIntents.retrieve(payment_intent_id);
      if (intent.metadata?.customer_id !== customerId) return json({ error: "Mismatch" }, 403);
      // A method the homeowner chose to save while paying the deposit, recorded
      // for the office as confirm_payment does (IP-37), now that the intent is
      // known to be this customer's. It never throws.
      const saving = paymentIntentSaveDecision(intent);
      if (saving.kind === "record") {
        await recordPortalSavedMethod(stripe, {
          companyId: portalCompanyId,
          customerId,
          stripeCustomerId: saving.stripeCustomerId,
          paymentMethodId: saving.paymentMethodId,
          via: "confirm_deposit_payment",
        });
      }
      if (intent.status !== "succeeded") {
        // "processing" is an ACH debit that has LEFT the customer's bank and
        // will not settle for days. This branch used to be `return
        // json({status})` and nothing else — the money was moving and no record
        // of it existed anywhere a guard could read.
        //
        // stripe-webhook places the same hold from payment_intent.processing,
        // keyed on the same intent id, and the (company_id, stripe_object_id)
        // unique constraint makes the two idempotent with respect to each
        // other. Both exist because either one can be late: the webhook can be
        // retried for minutes, and this call happens the instant the customer
        // confirms — whichever arrives first closes the window.
        if (intent.status === "processing" && intent.metadata?.quote_id) {
          const baseCents = Number(intent.metadata?.base_amount_cents) || intent.amount || 0;
          const { error: holdErr } = await supabase.rpc("place_quote_deposit_hold", {
            p_company_id: portalCompanyId,
            p_quote_id: intent.metadata.quote_id,
            p_customer_id: customerId,
            p_amount_cents: baseCents,
            p_stripe_object_id: intent.id,
            p_stripe_object_kind: "payment_intent",
            p_source: "client_portal",
            p_hold_days: 14,
          });
          if (holdErr) {
            // LOUD, and not fatal to the response: the debit has happened
            // whatever we do here, and telling the customer their payment
            // failed would be false. But no route can now see this money.
            console.error("[client-portal] DEPOSIT IN FLIGHT AND NOT HELD — the deposit can be collected again before it settles", {
              companyId: portalCompanyId, customerId, quoteId: intent.metadata.quote_id,
              intent: intent.id, baseCents, error: holdErr,
            });
          }
        }
        return json({ status: intent.status });
      }
      const quoteId = intent.metadata?.quote_id;
      const idPrefix = (quoteId || "").slice(0, 8).toUpperCase();
      // Record as a paid invoice so existing dashboards pick it up
      const baseAmount = Number(intent.metadata?.base_amount_cents) || intent.amount_received;
      // company_id is explicit and the result is CHECKED. Neither was true:
      // invoices.company_id is NOT NULL and the set_company_id trigger derives
      // it from auth_company_id(), which is null under the service role — so
      // this insert always raised, and because nothing looked at the result the
      // function still answered {status:"succeeded"}. Once Connect is onboarded
      // that means a deposit genuinely charged in Stripe and no invoice in the
      // books: money taken, nothing recorded.
      //
      // stripe_payment_intent_id is set so the DATABASE enforces idempotence:
      // invoices_stripe_pi_uk is UNIQUE on (company_id, stripe_payment_intent_id)
      // where the id is not null. This action is re-entrant — the success page
      // calls it again on every refresh — and it previously had no guard at
      // all, so a refresh inserted a second paid deposit invoice and overstated
      // collected revenue. A unique constraint beats a "does one exist?" read
      // here: the read can lose a race with a concurrent retry, the constraint
      // cannot.
      // ONE description for the invoice AND its line item. The two must not be
      // allowed to drift: depositDescriptionMatcher (top of this file), the
      // office's collect-deposit and CollectDeposit.tsx all decide "has this
      // quote's deposit already been paid?" by reading invoice DESCRIPTIONS.
      const depositDescription = `Deposit for Quote ${idPrefix}`;

      // ── RE-VALIDATE AT CAPTURE, NOT ONLY AT AUTHORISATION ──
      //
      // The guard that decided this amount ran when the PaymentIntent was
      // MINTED, and its client_secret has been live ever since. Nothing here
      // asked, again, what the quote still owed: `base_amount_cents` was
      // credited blind, and invoices_stripe_pi_uk is unique per INTENT, so two
      // intents for one quote settle twice.
      //
      // The recheck deliberately EXCLUDES this intent's own records — a
      // redelivery may already have written the invoice, and an ACH hold for
      // this very intent may still be pending — because counting either would
      // make every honest capture look like an over-capture.
      //
      // Every read here fails OPEN into "cannot judge", never into a number:
      // this branch cannot refuse anything (the money has already moved at
      // Stripe) so a failed read must not be allowed to invent an excess and
      // stamp OVER-COLLECTED on a clean receipt. It says it could not check.
      let captureNote: string | null = null;
      // The RECONCILED "already paid before this capture". The ledger credit
      // further down adds to this rather than to the raw ledger column: a ledger
      // left stale-high by a refund that was never decremented would otherwise
      // be added to, and the double would be permanent. null means the
      // re-validation could not run, and the credit falls back to the old
      // read-modify-write.
      let captureAlreadyPaidCents: number | null = null;
      if (quoteId) {
        const { data: capQuote, error: capQuoteErr } = await supabase
          .from("quotes")
          .select("id, quote_number, amount_total, deposit_mode, deposit_type, deposit_value, deposit_paid_cents")
          .eq("id", quoteId)
          .eq("company_id", portalCompanyId)
          .maybeSingle();
        const { data: capInv, error: capInvErr } = await supabase
          .from("invoices")
          .select("amount_paid, status, description, stripe_payment_intent_id")
          .eq("company_id", portalCompanyId)
          .eq("customer_id", customerId)
          .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
        const capHeldRows = await supabase
          .rpc("quote_deposit_holds_in_flight", { p_quote_id: quoteId, p_company_id: portalCompanyId });
        if (capQuoteErr || capInvErr || capHeldRows.error || !capQuote) {
          console.error("[client-portal] could not re-validate this deposit capture against what was outstanding; it was recorded WITHOUT that check", {
            companyId: portalCompanyId, customerId, quoteId, intent: intent.id, baseAmount,
            quoteError: capQuoteErr, invoiceError: capInvErr, holdError: capHeldRows.error,
          });
        } else {
          const capRequired = requiredDepositCents(capQuote) ?? 0;
          const capMatches = depositDescriptionMatcher(capQuote.id, capQuote.quote_number);
          const capMine = (capInv || []).filter((i: { description: string | null }) => capMatches(i.description));
          // This action is re-entrant — the success page calls it again on every
          // refresh, and stripe-webhook writes the same row. On a second run the
          // ledger already carries THIS intent's credit and, unlike its invoice,
          // a scalar cannot have it subtracted back out. Judging that state
          // would report the whole capture as an excess, so the judgement made
          // on the first run stands.
          const capAlreadyRecorded = capMine.some(
            (i: { stripe_payment_intent_id: string | null }) => i.stripe_payment_intent_id === intent.id,
          );
          const capReconciled = reconcileDepositPaid(
            capQuote.deposit_paid_cents,
            capMine.filter((i: { stripe_payment_intent_id: string | null }) =>
              i.stripe_payment_intent_id !== intent.id) as DepositInvoiceRow[],
          );
          const capHeld = (capHeldRows.data || [])
            .filter((h: { stripe_object_id: string }) => h.stripe_object_id !== intent.id)
            .reduce((s: number, h: { amount_cents: number | null }) => s + (Number(h.amount_cents) || 0), 0);
          captureAlreadyPaidCents = capAlreadyRecorded ? null : capReconciled.paidCents;
          const verdict = judgeDepositCapture({
            requiredCents: capRequired,
            alreadyPaidCents: capReconciled.paidCents,
            heldCents: capHeld,
            capturedCents: baseAmount,
          });
          if (!capAlreadyRecorded && verdict.overCaptured) {
            captureNote = overCaptureNote(verdict, baseAmount);
            // ERROR level, with every number needed to reconstruct it. This is
            // the homeowner having been charged for money the quote no longer
            // owed, and until now it left no trace anywhere.
            console.error("[client-portal] DEPOSIT OVER-COLLECTED — a capture landed for more than this quote still owed", {
              companyId: portalCompanyId, customerId, quoteId, intent: intent.id,
              capturedCents: baseAmount, requiredCents: capRequired,
              alreadyPaidCents: capReconciled.paidCents, heldCents: capHeld,
              outstandingCents: verdict.outstandingCents, excessCents: verdict.excessCents,
            });
          }
        }
      }

      // `.select("id")` because the line item below needs the invoice id. This
      // insert returned nothing at all before, which is part of why it was easy
      // to miss that nothing downstream of it existed.
      const { data: depositInvoice, error: depErr } = await supabase.from("invoices").insert({
        company_id: portalCompanyId,
        customer_id: customerId,
        status: "paid",
        amount_due: baseAmount,
        // subtotal_cents is derived by nothing (no trigger, not generated); a writer that leaves it 0 understates the first report that sums it.
        subtotal_cents: baseAmount,
        amount_paid: baseAmount,
        currency: "usd",
        description: depositDescription,
        // The over-capture is written onto the ROW, not only into a log line a
        // pool company will never read. This is the office's copy of the fact.
        notes: captureNote,
        paid_at: new Date().toISOString(),
        issued_at: new Date().toISOString(),
        stripe_customer_id: typeof intent.customer === "string" ? intent.customer : null,
        stripe_payment_intent_id: intent.id,
      }).select("id").maybeSingle();
      // 23505 means this exact payment intent is already in the books. That is
      // the happy path for a refresh, not a failure — and crucially it must NOT
      // fall through to the ledger credit below, or the refresh would credit the
      // deposit twice.
      if (depErr && depErr.code === "23505") {
        // ...but the CASH LEDGER is still attempted. Whoever inserted that
        // invoice credited the quote ledger, so this must not fall through to
        // the credit — the payments row is a different record with its own
        // failure mode, and the writer that got here first may have died between
        // the two, or (the case this whole fix exists for) may have been a
        // webhook that never arrived at all. recordDepositPaymentRow is guarded
        // by a read AND by payments_stripe_charge_uk, so running it on every
        // re-entry cannot produce a second row.
        const { data: existingInv, error: existingInvErr } = await supabase
          .from("invoices")
          .select("id, customer_id")
          .eq("company_id", portalCompanyId)
          .eq("stripe_payment_intent_id", intent.id)
          .maybeSingle();
        if (existingInvErr) {
          console.error("[client-portal] deposit already recorded but its invoice could not be re-read; cash-ledger row not attempted", {
            companyId: portalCompanyId, customerId, intent: intent.id, error: existingInvErr,
          });
        } else {
          await recordDepositPaymentRow({
            companyId: portalCompanyId,
            customerId: existingInv?.customer_id ?? customerId,
            invoiceId: existingInv?.id ?? null,
            intentId: intent.id,
            chargeId: chargeIdOf(intent),
            amountCents: intent.amount_received || baseAmount,
            baseCents: baseAmount,
            feeCents: Number(intent.metadata?.surcharge_cents) || 0,
            isAch: (intent.payment_method_types || []).includes("us_bank_account"),
          });
        }
        // The writer that banked this deposit first may have been one that
        // never approved the quote, so a refresh of the success page asks too.
        if (quoteId) {
          await approveQuoteForPaidDeposit(supabase, "client-portal", {
            quoteId,
            companyId: portalCompanyId,
            customerId,
          });
        }
        return json({ status: "succeeded", recorded: true, already_recorded: true });
      }
      if (depErr) {
        // The charge already succeeded at Stripe, so never report failure to the
        // customer — but this MUST be loud, because the money and the books have
        // diverged and only a human can reconcile it.
        console.error("[client-portal] DEPOSIT TAKEN BUT NOT RECORDED", {
          companyId: portalCompanyId, customerId, intent: intent.id, error: depErr,
        });
        return json({ status: "succeeded", recorded: false });
      }

      // ── The line item. THIS invoice is the homeowner's own receipt. ──
      //
      // InvoiceDetail.tsx:314 computes the subtotal by summing
      // line_items.amount — it does NOT read invoices.amount_due — so a deposit
      // invoice with no line items renders a $0.00 subtotal against its real
      // total. MEASURED live on the volume tenant: an invoice written with this
      // action's exact column list reported amount_due 10000 and
      // line_items_sum 0, beside a webhook-written deposit invoice reading
      // 10000 / 10000. It is the same omission that was found and fixed twice
      // in stripe-webhook and missed in this, the sibling writer.
      //
      // company_id is EXPLICIT. invoice_line_items.company_id is NOT NULL
      // DEFAULT auth_company_id(), which is NULL under the service role this
      // function runs as, so omitting it raises — measured, verbatim —
      //   22004 company_id is required: no tenant session present and none
      //         supplied (table invoice_line_items)
      // from the set_company_id() trigger, which is exactly how the same insert
      // failed silently in stripe-webhook on every delivery.
      //
      // NOT fatal to the response: the charge has already succeeded at Stripe
      // and the invoice row itself is correct, so the customer must never be
      // told the payment failed. It is logged loudly instead — the receipt is
      // wrong and only a human can put a line item back.
      if (!depositInvoice) {
        console.error("[client-portal] deposit invoice recorded but no id came back; its line item was NOT written and the receipt will read $0.00", {
          companyId: portalCompanyId, customerId, intent: intent.id, baseAmount,
        });
      } else {
        const { error: lineErr } = await supabase.from("invoice_line_items").insert({
          company_id: portalCompanyId,
          invoice_id: depositInvoice.id,
          description: depositDescription,
          quantity: 1,
          unit_amount: baseAmount,
          amount: baseAmount,
        });
        if (lineErr) {
          console.error("[client-portal] deposit invoice recorded but its LINE ITEM was not; the homeowner's receipt will show a $0.00 subtotal against the real total", {
            companyId: portalCompanyId, customerId, invoiceId: depositInvoice.id, intent: intent.id, baseAmount, error: lineErr,
          });
        }
      }

      // ── AND THE CASH LEDGER. ──
      //
      // The row public.payments carries for this deposit — see
      // recordDepositPaymentRow for why it belongs here as well as in
      // stripe-webhook, and for what makes the two safe to run in either order.
      // Written from THIS action because it runs the instant a card settles,
      // which is the moment the webhook is least likely to have arrived.
      await recordDepositPaymentRow({
        companyId: portalCompanyId,
        customerId,
        invoiceId: depositInvoice?.id ?? null,
        intentId: intent.id,
        chargeId: chargeIdOf(intent),
        amountCents: intent.amount_received || baseAmount,
        baseCents: baseAmount,
        feeCents: Number(intent.metadata?.surcharge_cents) || 0,
        isAch: (intent.payment_method_types || []).includes("us_bank_account"),
      });

      // Credit the deposit ledger the rest of the app reads. The invoice above
      // carries no quote_id (the column does not exist) and no job_id, so
      // without this the deposit is invisible to InvoiceCreate — and the
      // customer gets invoiced the full job total for work they have already
      // part-paid. Read-modify-write, and only from a read that succeeded: a
      // balance derived from a failed read must never reach a write.
      if (quoteId) {
        const { data: q, error: qErr } = await supabase
          .from("quotes")
          .select("deposit_paid_cents")
          .eq("id", quoteId)
          .eq("customer_id", customerId)
          .maybeSingle();
        if (qErr || !q) {
          console.error("[client-portal] deposit recorded but ledger NOT credited; the next invoice will not deduct it", {
            companyId: portalCompanyId, customerId, quoteId, baseAmount, error: qErr ?? "quote not found",
          });
        } else {
          // Credited from the RECONCILED figure when the capture re-validation
          // above was able to compute one, not from the raw column. A ledger
          // left stale-high by a refund nothing decremented would otherwise be
          // added to and the overstatement made permanent — collect-deposit's
          // manual path repairs the column the same way, for the same reason.
          const ledgerBase = captureAlreadyPaidCents ?? Number(q.deposit_paid_cents || 0);
          const { error: ledgerErr } = await supabase
            .from("quotes")
            .update({ deposit_paid_cents: ledgerBase + baseAmount })
            .eq("id", quoteId)
            .eq("customer_id", customerId);
          if (ledgerErr) {
            console.error("[client-portal] deposit recorded but ledger credit failed", {
              companyId: portalCompanyId, customerId, quoteId, baseAmount, error: ledgerErr,
            });
          }
        }
      }

      // A paid deposit is the customer's yes (QT-09). This action never
      // approved the quote, so a homeowner who paid their deposit here left it
      // waiting for the office. Asked of the ledger now that it carries this
      // payment; a deposit that only part-covers the quote approves nothing.
      if (quoteId) {
        await approveQuoteForPaidDeposit(supabase, "client-portal", {
          quoteId,
          companyId: portalCompanyId,
          customerId,
        });
      }

      // The money landed and the ledger has been credited, so the hold placed
      // when this intent was `processing` stops counting. LAST, after the
      // credit: a crash in between leaves the deposit counted twice, which only
      // REFUSES a further collection until the hold expires, whereas releasing
      // first would open a window with the deposit in neither term.
      //
      // stripe-webhook settles the same hold from payment_intent.succeeded.
      // Both are idempotent — the SQL only touches a row still `pending` — and
      // both exist because either event can be the one that is lost.
      const { error: settleErr } = await supabase.rpc("resolve_quote_deposit_hold", {
        p_company_id: portalCompanyId,
        p_stripe_object_id: intent.id,
        p_resolution: "settled",
        p_note: "client-portal confirm_deposit_payment: settled and recorded",
      });
      if (settleErr) {
        console.error("[client-portal] deposit recorded but its in-flight hold was NOT settled; it will keep blocking further collection on this quote until it expires", {
          companyId: portalCompanyId, customerId, quoteId, intent: intent.id, error: settleErr,
        });
      }
      return json({ status: "succeeded", recorded: true });
    }

    // ── APPOINTMENTS / VISITS ──
    if (action === "list_appointments") {
      // Visits live under locations; resolve via this customer's locations
      const { data: locs, error: locsErr } = await supabase
        .from("locations")
        .select("id, name, address, city, state, zip")
        .eq("customer_id", customerId)
        // Service-role read with RLS off, and the ids it returns are fed
        // straight into the visits `.in()` below — so anything that got in here
        // would come back out as somebody else's service schedule. properties
        // carries a composite (company_id, customer_id) FK so this is already
        // true by construction; the filter makes it true by instruction as well.
        .eq("company_id", portalCompanyId);
      // `!locIds.length` is a legitimate "this customer has no properties", and
      // an unbound failure is indistinguishable from it — the Appointments tab
      // shows "nothing scheduled" to a customer who has a visit tomorrow.
      if (locsErr) {
        console.error("[client-portal] locations read failed", {
          companyId: portalCompanyId, customerId, error: locsErr,
        });
        return json({ error: "Could not load your appointments; please try again" }, 503);
      }
      const locIds = (locs || []).map((l: any) => l.id);
      if (!locIds.length) return json({ appointments: [] });
      // visits keys its location as `property_id`; the old `location_id` filter
      // matched no column, so the Appointments tab came back empty for everyone.
      const { data: visits, error: visitsErr } = await supabase
        .from("visits")
        .select("id, scheduled_date, scheduled_time, status, notes, property_id, visit_type")
        .in("property_id", locIds)
        .eq("company_id", portalCompanyId)
        .order("scheduled_date", { ascending: false })
        .limit(100);
      if (visitsErr) return json({ error: visitsErr.message }, 500);
      const byLoc = new Map((locs || []).map((l: any) => [l.id, l]));
      const enriched = (visits || []).map((v: any) => ({
        ...v,
        location_id: v.property_id,
        location: byLoc.get(v.property_id) || null,
      }));
      return json({ appointments: enriched });
    }

    // ── REQUESTS ──
    if (action === "list_requests") {
      const { data, error } = await supabase
        .from("work_orders")
        .select("id, title, status, created_at, work_order_type, description, location:locations(name, address, city, state, zip)")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(100);
      // An empty list tells a customer their service request was never received,
      // so they submit it again — and the office gets two work orders for one
      // problem. Report the failure instead.
      if (error) {
        console.error("[client-portal] request list failed", { companyId: portalCompanyId, customerId, error });
        return json({ error: "Could not load your requests; please try again" }, 503);
      }
      return json({ requests: data || [] });
    }

    if (action === "create_request") {
      // The type is not the homeowner's to pick: the office's list is the
      // vocabulary, and "service" (the old default) was in none of its filters
      // or badges, so a portal request could not be found by type (WO-17).
      const { title, description } = body as { title?: string; description?: string };
      if (!title) return json({ error: "title required" }, 400);
      const { data, error } = await supabase
        .from("work_orders")
        .insert({
          // Explicit: the set_company_id trigger reads auth_company_id(), which
          // is null under the service role, so this insert failed outright and
          // showed the homeowner the raw trigger error.
          company_id: portalCompanyId,
          customer_id: customerId,
          title,
          description: description || null,
          work_order_type: PORTAL_REQUEST_WORK_ORDER_TYPE,
          status: "new",
        })
        .select()
        .single();
      if (error) return json({ error: error.message }, 400);
      return json({ request: data });
    }

    // ── WALLET — saved Stripe payment methods ──
    if (action === "wallet") {
      // This referenced a module-level `stripe` binding that was deliberately
      // removed when Connect landed (see the note at the top of this file), so
      // the line threw ReferenceError and the action answered 500
      // "stripe is not defined". The portal's WalletView swallows it with
      // `.catch(() => setItems([]))`, so a customer with saved cards just saw an
      // empty wallet and no explanation. Resolve the tenant's client properly;
      // without Connect it raises ConnectNotReadyError and the outer catch turns
      // that into the honest 409.
      const stripe = await getStripe(portalCompanyId);
      const { data: cust, error: custErr } = await supabase
        .from("customers")
        .select("email")
        .eq("id", customerId)
        .single();
      // `{methods: []}` means "you have no saved cards", and WalletView renders
      // exactly that. A customer who believes their card is gone re-enters it,
      // which is how one account ends up with the same card attached three
      // times. It is also the same silent-empty-wallet symptom the comment above
      // describes, arriving by a different route.
      if (custErr) {
        console.error("[client-portal] wallet customer read failed", {
          companyId: portalCompanyId, customerId, error: custErr,
        });
        return json({ error: "Could not load your saved payment methods; please try again" }, 503);
      }
      // Every Stripe customer that is this homeowner's, and none that is only
      // someone else's with the same email (IP-46). A card saved while paying an
      // invoice sits on that invoice's customer, which the first customer for
      // the email often is not.
      const owned = await resolvePortalStripeCustomers(stripe, {
        companyId: portalCompanyId, customerId, email: cust?.email || null,
      });
      if (!owned) return json({ error: "Could not load your saved payment methods; please try again" }, 503);
      // Cards first, then banks, each method once however many owned customers
      // it is read through.
      const cards: Array<Record<string, unknown>> = [];
      const banks: Array<Record<string, unknown>> = [];
      const seenMethods = new Set<string>();
      for (const { id } of owned) {
        const pms = await stripe.paymentMethods.list({ customer: id, type: "card" });
        const acct = await stripe.paymentMethods.list({ customer: id, type: "us_bank_account" });
        for (const p of pms.data) {
          if (seenMethods.has(p.id)) continue;
          seenMethods.add(p.id);
          cards.push({
            id: p.id,
            type: "card",
            brand: p.card?.brand,
            last4: p.card?.last4,
            exp_month: p.card?.exp_month,
            exp_year: p.card?.exp_year,
          });
        }
        for (const p of acct.data) {
          if (seenMethods.has(p.id)) continue;
          seenMethods.add(p.id);
          banks.push({
            id: p.id,
            type: "bank",
            bank_name: p.us_bank_account?.bank_name,
            last4: p.us_bank_account?.last4,
          });
        }
      }
      return json({ methods: [...cards, ...banks] });
    }

    // ── WALLET — create SetupIntent so the client can add a payment method ──
    if (action === "create_setup_intent") {
      const stripe = await getStripe(portalCompanyId);
      const { data: cust, error: custErr } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customerId)
        .single();
      // Fails closed into a 400 that blames the customer for a missing email
      // they may well have on file. Say what actually happened, and make it
      // retryable rather than a dead end.
      if (custErr) {
        console.error("[client-portal] setup-intent customer read failed", {
          companyId: portalCompanyId, customerId, error: custErr,
        });
        return json({ error: "Could not start this; please try again" }, 503);
      }
      if (!cust?.email) return json({ error: "Customer email required to save a payment method" }, 400);
      // Saved onto a customer that is this homeowner's (IP-46); a new one is
      // stamped with the CRM customer so it is never mistaken for another's.
      const owned = await resolvePortalStripeCustomers(stripe, {
        companyId: portalCompanyId, customerId, email: cust.email,
      });
      if (!owned) return json({ error: "Could not start this; please try again" }, 503);
      const stripeCustomerId = owned[0]?.id
        || (await stripe.customers.create({ name: cust?.name || undefined, email: cust.email, metadata: { customer_id: customerId } })).id;
      // Card and US bank account only, named, where this used to take every
      // method the connected account enables (IP-26). A saved Link or Cash App
      // method was recorded for the office as its raw type, and the office books
      // every type but "card" as a bank payment with no card surcharge, while the
      // wallet lists and removes only these two, so the homeowner could neither
      // see nor remove it. Recorded as a product choice: the wallet offers Card
      // and Bank (ACH).
      const baseSetupParams = {
        customer: stripeCustomerId,
        usage: "off_session" as const,
        metadata: { customer_id: customerId, source: "client_portal_wallet" },
      };
      // A bank account is saved only when it verifies instantly (IP-26). One that
      // needed microdeposits ended in requires_action, which record_saved_method
      // never saw and no webhook records, so it never reached the office.
      const setupParams = {
        ...baseSetupParams,
        payment_method_types: [...PORTAL_SAVABLE_METHOD_TYPES],
        payment_method_options: portalBankPaymentOptions("us_bank_account"),
      };
      const si = await stripe.setupIntents.create(setupParams).catch(async (e: unknown) => {
        // Connected accounts are created asking for card payments only, so ACH,
        // or its instant verification, may not be active on this one, and Stripe
        // refuses the whole request for naming it. Card alone keeps the wallet
        // working for that tenant; any other failure is answered as before.
        if (!stripeRefusedPaymentMethodType(e)) throw e;
        console.warn("[client-portal] bank accounts are not available on this connected account; the wallet offers card only", {
          companyId: portalCompanyId, customerId, error: e instanceof Error ? e.message : String(e),
        });
        return await stripe.setupIntents.create({ ...baseSetupParams, payment_method_types: ["card"] });
      });
      return json({ client_secret: si.client_secret, setup_intent_id: si.id });
    }

    // ── WALLET — record a method saved through the wallet for the office ──
    //
    // The page calls this once stripe.confirmSetup succeeds. The wallet promises
    // that saving lets the company charge future invoices automatically, and
    // office autopay and Collect Payment read only customer_payment_methods,
    // which nothing wrote for a wallet save (IP-26). Everything is read back
    // from Stripe on the tenant's own account and judged against this token's
    // customer; nothing the browser sends but the SetupIntent id is trusted.
    //
    // Not covered here: a browser that closes before this call. That needs a
    // stripe-webhook setup_intent.succeeded case and the Connect endpoint
    // subscribed to it. A bank account that needs microdeposit verification is
    // no longer offered: create_setup_intent asks for instant verification.
    if (action === "record_saved_method") {
      const { setup_intent_id } = body as { setup_intent_id?: string };
      if (!setup_intent_id) return json({ error: "setup_intent_id required" }, 400);
      const stripe = await getStripe(portalCompanyId);
      let retrieveError: unknown = null;
      const si = await stripe.setupIntents.retrieve(setup_intent_id).catch((e: unknown) => {
        retrieveError = e;
        return null;
      });
      if (!si) {
        const code = (retrieveError as { code?: string } | null)?.code;
        if (code === "resource_missing") return json({ error: "Unknown payment method setup" }, 404);
        console.error("[client-portal] could not retrieve the wallet SetupIntent", {
          companyId: portalCompanyId, customerId, setupIntentId: setup_intent_id,
          error: retrieveError instanceof Error ? retrieveError.message : String(retrieveError),
        });
        return json({ error: "Could not confirm this payment method; please try again" }, 502);
      }
      const decision = walletSetupIntentDecision(si, customerId);
      if (decision.kind === "refused") {
        console.warn("[client-portal] record_saved_method refused", {
          companyId: portalCompanyId, customerId, setupIntentId: si.id, reason: decision.reason,
        });
        return json({ error: "Not allowed" }, 403);
      }
      if (decision.kind !== "record") return json({ status: si.status, recorded: false });
      const result = await recordPortalSavedMethod(stripe, {
        companyId: portalCompanyId,
        customerId,
        stripeCustomerId: decision.stripeCustomerId,
        paymentMethodId: decision.paymentMethodId,
        via: "wallet",
      });
      return json({ status: si.status, recorded: result === "recorded" || result === "already", reason: result });
    }

    // ── WALLET — detach a saved payment method ──
    if (action === "delete_payment_method") {
      const stripe = await getStripe(portalCompanyId);
      const { payment_method_id } = body as { payment_method_id?: string };
      if (!payment_method_id) return json({ error: "payment_method_id required" }, 400);
      // Verify the PM belongs to this customer's Stripe customer
      const { data: cust, error: custErr } = await supabase
        .from("customers")
        .select("email")
        .eq("id", customerId)
        .single();
      // This read IS the ownership check: the Stripe customer resolved from this
      // email is what `pm.customer` is compared against before the detach. It
      // fails CLOSED — a missing email 403s well before anything is detached,
      // which is the correct direction for a gate — but a 403 tells a customer
      // they are not allowed to remove their own card, and they call the office
      // about it. 503 says the true thing and invites a retry.
      if (custErr) {
        console.error("[client-portal] ownership-check customer read failed; refusing to detach", {
          companyId: portalCompanyId, customerId, error: custErr,
        });
        return json({ error: "Could not remove that payment method; please try again" }, 503);
      }
      // The method must be on a Stripe customer that is this homeowner's
      // (IP-46). The first customer for the email was shared by every CRM
      // customer with that email, so one could detach another's card. These
      // are the same customers the wallet lists.
      const owned = await resolvePortalStripeCustomers(stripe, {
        companyId: portalCompanyId, customerId, email: cust?.email || null,
      });
      if (!owned) return json({ error: "Could not remove that payment method; please try again" }, 503);
      const pm = await stripe.paymentMethods.retrieve(payment_method_id);
      if (!(typeof pm.customer === "string" && owned.some((c) => c.id === pm.customer))) {
        return json({ error: "Not allowed" }, 403);
      }
      await stripe.paymentMethods.detach(payment_method_id);
      // And the office's copy (IP-26). A method saved in the portal is recorded
      // in customer_payment_methods now, so without this a method the homeowner
      // removed would stay listed for the office and could be picked for
      // autopay. The detach above has already happened, so a charge on it now
      // fails at Stripe rather than succeeding; a failure here is logged loudly
      // but still answered as removed, which is true of the method itself.
      const { error: rowErr } = await supabase
        .from("customer_payment_methods")
        .delete()
        .eq("company_id", portalCompanyId)
        .eq("customer_id", customerId)
        .eq("stripe_payment_method_id", payment_method_id)
        .select("id");
      if (rowErr) {
        console.error("[client-portal] METHOD DETACHED BUT STILL LISTED FOR THE OFFICE -- customer_payment_methods delete failed", {
          companyId: portalCompanyId, customerId, paymentMethodId: payment_method_id, error: rowErr,
        });
      }
      return json({ success: true });
    }

    // ── REFER A FRIEND — creates a lead ──
    if (action === "refer_friend") {
      const { friend_name, friend_phone, friend_email, notes } = body as {
        friend_name?: string; friend_phone?: string; friend_email?: string; notes?: string;
      };
      if (!friend_name) return json({ error: "friend_name required" }, 400);
      const { data: refCust, error: refCustErr } = await supabase
        .from("customers")
        .select("name, business_name")
        .eq("id", customerId)
        .single();
      // Genuinely benign, and the only site in this file where continuing is
      // clearly right. This row supplies nothing but the attribution text inside
      // the new lead's notes, and `|| "client portal"` is a real fallback rather
      // than a failure wearing a default's clothes. The referral is still
      // created, still on the tenant resolved from the token, still a lead —
      // it just loses the referrer's name, which a human can recover from the
      // portal token if they need to.
      if (refCustErr) {
        console.warn("[client-portal] referrer lookup failed; recording the lead unattributed", refCustErr.message);
      }
      const refName = refCust?.business_name || refCust?.name || "client portal";
      const { error } = await supabase.from("customers").insert({
        // Explicit company_id — same reason as the two inserts above: under the
        // service role the set_company_id trigger has no auth_company_id() to
        // read, so this failed and returned the trigger's internal text to the
        // homeowner.
        company_id: portalCompanyId,
        name: friend_name,
        phone: friend_phone || null,
        email: friend_email || null,
        notes: `Referral from ${refName}. ${notes || ""}`.trim(),
        lead_source: "referral",
        // A referral is a lead, and `status` is the customer_status enum:
        // lead, active, archived. Nothing sets it here, so the column default
        // applied; naming it keeps a referral out of the active-client list.
        status: "lead",
        lead_pipeline_status: "lead",
      });
      if (error) return json({ error: error.message }, 400);
      return json({ success: true });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[client-portal] error", msg);
    if (e instanceof ConnectNotReadyError) {
      // A homeowner is looking at this page. Say the company cannot take card
      // payments yet without exposing why -- their vendor's onboarding status
      // is not a customer's business, and "try again later" is actionable
      // enough (they can still pay by check).
      return json(
        { error: "This company is not set up to accept online payments yet.", code: e.code },
        e.status,
      );
    }
    return json({ error: msg }, 500);
  }
});