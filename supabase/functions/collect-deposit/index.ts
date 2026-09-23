import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { requireTenant, TenantAuthError, type TenantCaller } from "../_shared/tenant.ts";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";
import { appUrl } from "../_shared/app-url.ts";
import { type DepositInvoiceRow, reconcileDepositPaid } from "../_shared/deposit-reconciliation.ts";
import { depositCardSave } from "../_shared/checkout-payment-method.ts";
import { depositBilledOnJobInvoice, officeDepositRefusal, officeJobInvoicedRefusal } from "../_shared/quote-deposit-open.ts";
// What a quote's deposit asks for, never more than the quote total. The one
// rule every deposit reader uses (QT-06); do not reintroduce a local copy.
import { requiredDepositCents } from "../_shared/quote-deposit.ts";

// "Does this invoice description record a deposit against THIS quote?" — the
// ONE implementation, shared with client-portal, stripe-webhook and the office
// screen. This file used to carry it INLINE (two consts and a `.filter()`
// predicate) while two other routes carried their own function-shaped copies,
// with nothing asserting the three agreed. That agreement is the entire defence
// against charging a deposit twice. Do not reintroduce a local copy.
import {
  DEPOSIT_DESCRIPTION_PREFILTER,
  depositDescriptionMatcher,
} from "../_shared/deposit-matcher.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status,
  });
}

/**
 * ── AN IDEMPOTENCY KEY THAT IS A FUNCTION OF WHAT IT GUARDS ──
 *
 * Stripe replays a key only when the params match exactly; the same key with
 * different params is a hard 400, "Keys for idempotent requests can only be
 * used with the same parameters they were first used with."
 *
 * The checkout session key here was `quote-deposit-<quote>-<cents>-<card|ach>`,
 * three values the request is NOT a pure function of. The session also carries
 * a Stripe customer id resolved by `customers.list({email})` with a
 * fall-through to `customers.create()` (a new id on every call for a customer
 * Stripe has never seen), the request's own Origin header baked into
 * success_url and cancel_url, and four metadata figures read live off the
 * ledger — deposit_paid_cents_at_checkout, deposit_in_flight_cents_at_checkout,
 * expected_deposit_cents, remaining_deposit_cents — any of which can move
 * between two calls that charge the same amount. Each is a 400 the office user
 * would see as a failed "Collect Deposit". It is the identical shape that was
 * MEASURED failing in client-portal's create_deposit_payment_intent; fixed here
 * before it is measured failing too.
 *
 * Hashing the params keeps the protection the key exists for — two clicks with
 * everything the same still return the FIRST session rather than minting a
 * second checkout for one deposit — while removing the failure the shortfall
 * created.
 */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  // Key order is not part of a request's identity, so it must not be part of
  // the fingerprint.
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

async function paramsFingerprint(params: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(params)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Stripe's own classification of that 400, on either spelling the SDK exposes. */
function isIdempotencyConflict(e: unknown): boolean {
  const err = e as { type?: string; rawType?: string; message?: string } | null;
  return err?.type === "idempotency_error" || err?.rawType === "idempotency_error" ||
    (typeof err?.message === "string" && err.message.includes("Keys for idempotent requests"));
}

/**
 * The payment methods a MANUAL deposit record may claim, and their labels.
 *
 * The label is derived HERE, from a closed set, rather than taken from the
 * request. This endpoint writes the label into invoices.notes, and a label the
 * caller supplies is caller-controlled text on a financial record.
 *
 * `card`/`ach` are absent on purpose: those are the Stripe checkout methods and
 * they are recorded by the webhook when the money actually moves, never by a
 * manual entry.
 */
const MANUAL_PAYMENT_METHODS: Record<string, { label: string; isCard: boolean }> = {
  other: { label: "Other", isCard: false },
  record_ach: { label: "Bank Payment (ACH)", isCard: false },
  cash: { label: "Cash", isCard: false },
  check: { label: "Check", isCard: false },
  record_card: { label: "Credit/Debit Card", isCard: true },
  cashapp: { label: "Cash App", isCard: false },
  paypal: { label: "PayPal", isCard: false },
  venmo: { label: "Venmo", isCard: false },
  zelle: { label: "Zelle", isCard: false },
};

/**
 * The service-role client requireTenant() hands back.
 *
 * Taken off TenantCaller rather than re-imported from supabase-js, so this file
 * has exactly one source of truth for what that client is, and so neither
 * helper below needs an `any`.
 */
type AdminClient = TenantCaller["supabase"];

/** A refusal that already knows its status code and response body. */
class DepositRefusal extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;
  constructor(status: number, body: Record<string, unknown>) {
    super(String(body.error ?? "Deposit refused"));
    this.name = "DepositRefusal";
    this.status = status;
    this.body = body;
  }
}

interface DepositHold {
  amount_cents: number;
  stripe_object_id: string;
  stripe_object_kind: string;
  source: string;
  created_at: string;
  expires_at: string;
}

interface DepositState {
  quote: {
    id: string;
    quote_number: number | null;
    customer_id: string;
    status: string | null;
    property_id: string | null;
    amount_total: number | null;
    deposit_mode: string | null;
    deposit_type: string | null;
    deposit_value: number | null;
    deposit_paid_cents: number | null;
  };
  requiredCents: number;
  ledgerPaidCents: number;
  invoicePaidCents: number;
  paidCents: number;
  heldCents: number;
  holds: DepositHold[];
  remainingCents: number;
}

/**
 * What this quote asks for, what has been collected, what is still clearing,
 * and therefore what may be charged right now.
 *
 * ONE computation, shared by both actions below. The checkout action and the
 * manual-record action used to answer this question in two different places —
 * this function and, for the manual path, nothing at all on the server — which
 * is precisely how the two could disagree about the same quote.
 *
 * Every read failure REFUSES. Not one of them is allowed to flatten into a
 * zero: a missing prior payment reads as "nothing has been paid" and bills the
 * homeowner their deposit a second time.
 */
async function loadDepositState(
  supabaseAdmin: AdminClient,
  companyId: string,
  quoteId: string,
): Promise<DepositState> {
  // deposit_paid_cents is the ledger. It was not selected here once, and that
  // omission is what let a deposit be taken twice: the homeowner paid through
  // the portal or a Stripe checkout, the webhook credited deposit_paid_cents,
  // and this function -- which never looked -- happily created a second
  // checkout for the full deposit again.
  //
  // property_id comes back for the manual-record action's invoice. status
  // decides whether a deposit may be taken at all (QT-02).
  const { data: quote, error: quoteErr } = await supabaseAdmin
    .from("quotes")
    .select("id, quote_number, customer_id, status, property_id, amount_total, deposit_mode, deposit_type, deposit_value, deposit_paid_cents")
    .eq("id", quoteId)
    .eq("company_id", companyId)
    .maybeSingle();
  // Every number below turns this row into an amount charged to a card. A
  // read that failed must not be flattened into "Quote not found" and must
  // never reach the arithmetic.
  if (quoteErr) {
    console.error("[collect-deposit] quote lookup failed; refusing", {
      companyId,
      quoteId,
      error: quoteErr,
    });
    throw new Error("Could not load this quote; no deposit was attempted");
  }
  if (!quote) throw new Error("Quote not found");

  // ── The quote's status, before anything else is read ──
  //
  // This function judged money only, so both actions took a deposit on a quote
  // the customer had declined or the office had archived (QT-02). It runs here,
  // ahead of the prior-payment and hold reads, so the manual record and the
  // Checkout path are refused alike. The office's way back is Mark as Approved,
  // which the message says. Draft and converted stay collectable, except once
  // the quote's job has been invoiced (next); see _shared/quote-deposit-open.ts
  // for why the portal is narrower.
  const refusal = officeDepositRefusal(quote.status);
  if (refusal) throw new DepositRefusal(409, { ...refusal });

  // ── A job made from this quote that has already been invoiced ──
  //
  // A deposit is credited only by an invoice created after it (InvoiceCreate's
  // prefill). Once the quote's job has an invoice that is not void, a deposit
  // recorded or charged here becomes its own paid invoice and comes off nothing,
  // so the customer pays that money twice. With no deposit configured this
  // action collects the whole quote, which made it a second bill for all of the
  // work. Status does not tell: JobCreate gives an approved or sent quote a job
  // without converting it. Trashed jobs count, because their invoices still bill.
  /* soft-delete-ok: a trashed job made from this quote can still have a live invoice that billed its work */
  const { data: quoteJobs, error: quoteJobsErr } = await supabaseAdmin
    .from("jobs")
    .select("id")
    .eq("quote_id", quote.id)
    .eq("company_id", companyId);
  if (quoteJobsErr) {
    console.error("[collect-deposit] quote's job lookup failed; refusing", { companyId, quoteId, error: quoteJobsErr });
    throw new Error("Could not check this quote's job; no deposit was attempted");
  }
  if (quoteJobs && quoteJobs.length > 0) {
    const jobIds = quoteJobs.map((j: { id: string }) => j.id);
    const { data: jobInvoices, error: jobInvoicesErr } = await supabaseAdmin
      .from("invoices")
      .select("status")
      .in("job_id", jobIds)
      .eq("company_id", companyId);
    if (jobInvoicesErr) {
      console.error("[collect-deposit] quote's job invoice lookup failed; refusing", { companyId, quoteId, error: jobInvoicesErr });
      throw new Error("Could not check this quote's job; no deposit was attempted");
    }
    if (depositBilledOnJobInvoice((jobInvoices || []).map((i: { status: string | null }) => i.status))) {
      throw new DepositRefusal(409, { ...officeJobInvoicedRefusal(quote.status) });
    }
  }

  const totalCents = Number(quote.amount_total) || 0;
  // What this quote asks for in total. With no deposit configured the office
  // collects the whole quote, so that is the required figure. A configured
  // deposit is never more than the quote total.
  const requiredCents = requiredDepositCents(quote) ?? totalCents;

  // ── What has already been collected ──
  //
  // Belt and braces, exactly as client-portal does it. The ledger column is
  // authoritative (QuoteDetail, JobDetail and InvoiceCreate all read it), but
  // the webhook that records a Stripe-checkout deposit writes the invoice
  // first and credits the ledger second, logging and returning 200 if that
  // credit fails. So a deposit invoice can exist with the ledger un-credited.
  // Taking the LARGER of the two can only ever REDUCE what is charged, which
  // is the safe direction for a number that becomes a card charge.
  const ledgerPaidCents = Number(quote.deposit_paid_cents) || 0;

  // Four routes record a deposit and each writes its own description (the
  // spellings are listed in _shared/deposit-matcher.ts). Narrow the read on the
  // one substring they all share and let the shared matcher decide, rather than
  // assembling a PostgREST `.or()` out of values that could contain its
  // delimiters.
  const matchesThisQuote = depositDescriptionMatcher(quote.id, quote.quote_number);
  const { data: depInvoices, error: depInvErr } = await supabaseAdmin
    .from("invoices")
    // `status` is new and it is load-bearing. It is the only field on these
    // rows that says money went BACK to the customer, and without it the
    // reconciliation below cannot tell a ledger that is AHEAD because a credit
    // was lost from a ledger that is ahead because a refund was never applied.
    .select("amount_paid, status, description")
    .eq("company_id", companyId)
    .eq("customer_id", quote.customer_id)
    .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
  // A discarded error sums to zero, walks past the "already paid" guard and
  // bills the homeowner their deposit a second time. There is no safe amount
  // to charge when the prior-payments read failed, so charge nothing.
  if (depInvErr) {
    console.error("[collect-deposit] prior-deposit lookup failed; refusing", {
      companyId,
      quoteId,
      error: depInvErr,
    });
    throw new Error("Could not confirm what has already been paid on this quote; no deposit was attempted");
  }
  const matchedDepositInvoices = (depInvoices || [])
    .filter((i: { description: string | null }) => matchesThisQuote(i.description))
    .map((i: DepositInvoiceRow) => i);

  // ── The reconciliation, and the one direction it used to get wrong ──
  //
  // This was `Math.max(ledgerPaidCents, invoicePaidCents)`. That is right for a
  // LOST ledger credit and exactly wrong for a REFUND, which is the one
  // direction the ledger never moves: all four writers of deposit_paid_cents
  // are `+`. MEASURED on quote #900101 of the volume tenant — deposit invoice
  // at amount_paid 0 / status refunded, ledger still 10000 — this function
  // answered `409 deposit_already_paid` on a deposit that had been given back,
  // and the quote was uncollectable for ever. reconcileDepositPaid() lets the
  // invoices win when, and only when, one of them records a refund; see its
  // header for why those are the only two ways the pair can disagree.
  const reconciled = reconcileDepositPaid(ledgerPaidCents, matchedDepositInvoices);
  const invoicePaidCents = reconciled.invoicePaidCents;
  const paidCents = reconciled.paidCents;
  // A ledger sitting above the invoices WITH a refund on record is the S2 defect
  // caught in the act. stripe-webhook's charge.refunded now decrements the
  // ledger, so reaching here means that decrement never ran — a refund issued
  // from the Stripe dashboard against a charge whose invoice could not be found,
  // or a ledger UPDATE that failed. The guard is right either way; the ledger is
  // stale and a human should know.
  if (reconciled.refundSeen && reconciled.ledgerAheadCents > 0) {
    console.error("[collect-deposit] STALE DEPOSIT LEDGER: a refund is recorded on this quote's deposit invoices but quotes.deposit_paid_cents was never decremented", {
      companyId,
      quoteId,
      ledgerPaidCents: reconciled.ledgerPaidCents,
      invoicePaidCents: reconciled.invoicePaidCents,
      ledgerAheadCents: reconciled.ledgerAheadCents,
    });
  }

  // ── The third term: DEBITED, and not yet landed ──
  //
  // Both figures above can only ever see SETTLED money. An ACH deposit — the
  // office's own "Bank payment (ACH)" button asks Stripe for `us_bank_account`
  // by name — leaves the customer's account IMMEDIATELY and settles days
  // later. Until it settles quotes.deposit_paid_cents is 0, no deposit invoice
  // exists, and `paidCents` above is 0, so this function used to mint a second
  // checkout for the whole deposit. MEASURED live on the volume tenant: with
  // $100.00 in flight, ledgerPaidCents=0, invoicePaidCents=0, paidCents=0,
  // remainingCents=10000 — the full deposit, offered again.
  //
  // quote_deposit_hold_cents() is the ONLY implementation of "which holds
  // count"; client-portal and the office screen call the same function rather
  // than re-deriving the rule. p_company_id is passed explicitly because this
  // runs under the service role, which bypasses RLS — the fence has to be
  // written on the call.
  const { data: holdRows, error: holdErr } = await supabaseAdmin
    .rpc("quote_deposit_holds_in_flight", { p_quote_id: quoteId, p_company_id: companyId });
  if (holdErr) {
    console.error("[collect-deposit] in-flight deposit lookup failed; refusing", {
      companyId,
      quoteId,
      error: holdErr,
    });
    throw new Error("Could not confirm whether a payment is already clearing on this quote; no deposit was attempted");
  }
  const holds = (holdRows || []) as DepositHold[];
  const heldCents = holds.reduce((sum, h) => sum + (Number(h.amount_cents) || 0), 0);

  return {
    quote,
    requiredCents,
    ledgerPaidCents,
    invoicePaidCents,
    paidCents,
    heldCents,
    holds,
    remainingCents: Math.max(0, requiredCents - paidCents - heldCents),
  };
}

/** Refuse, loudly and specifically, when nothing remains to collect. */
function refuseIfNothingRemains(state: DepositState): void {
  if (state.remainingCents > 0) return;
  // ── SETTLED money is checked FIRST, and that ordering is the whole point ──
  //
  // This used to branch on `heldCents > 0` before asking whether the deposit was
  // already covered by money that has LANDED. remaining is 0 whenever
  // paid + held >= required, so a quote whose deposit is fully PAID while a
  // hold is still on the row — an ACH hold whose settle never released it, a
  // second attempt that is still clearing, a hold running out its 14 days —
  // was told "still clearing, nothing further can be collected until it lands
  // or is returned". That is a false statement about money that has already
  // landed, made to the office and, in client-portal's copy of the same
  // ordering, to the homeowner who paid it.
  //
  // "Already paid in full" is the stronger and truer fact, so it is tested
  // first. `deposit_payment_in_flight` now means what it says: settled money
  // does NOT cover the deposit and the difference is in flight.
  if (state.paidCents >= state.requiredCents) {
    throw new DepositRefusal(409, {
      error: "This quote's deposit has already been paid in full",
      code: "deposit_already_paid",
      required_cents: state.requiredCents,
      paid_cents: state.paidCents,
      in_flight_cents: state.heldCents,
      remaining_cents: 0,
    });
  }
  if (state.heldCents > 0) {
    // A DIFFERENT fact from "already paid", and it must be said differently:
    // the money has left the customer's bank but has not landed, and if the
    // bank returns it this quote becomes collectable again. Telling the office
    // "already paid" here would be a false statement about money that may yet
    // fail.
    const soonest = state.holds
      .map((h) => h.expires_at)
      .sort()[0] ?? null;
    throw new DepositRefusal(409, {
      error: `A payment of $${(state.heldCents / 100).toFixed(2)} for this deposit is still clearing and has not settled yet. Nothing further can be collected until it lands or is returned.`,
      code: "deposit_payment_in_flight",
      required_cents: state.requiredCents,
      paid_cents: state.paidCents,
      in_flight_cents: state.heldCents,
      remaining_cents: 0,
      in_flight_until: soonest,
    });
  }
  throw new DepositRefusal(409, {
    error: "This quote's deposit has already been paid in full",
    code: "deposit_already_paid",
    required_cents: state.requiredCents,
    paid_cents: state.paidCents,
    remaining_cents: 0,
  });
}

/**
 * How much to charge, given what the caller asked for.
 *
 * The cap is the REMAINING balance — not the full quote total, which is what
 * allowed a second full deposit through. An amount the caller did supply and
 * that we cannot honour is refused rather than quietly rewritten.
 */
function resolveChargeCents(state: DepositState, amountCents: unknown): number {
  if (amountCents === undefined || amountCents === null || amountCents === "") {
    return state.remainingCents;
  }
  const requested = Number(amountCents);
  if (!Number.isInteger(requested) || requested <= 0) {
    throw new Error("amount_cents must be a positive whole number of cents");
  }
  if (requested > state.remainingCents) {
    throw new DepositRefusal(409, {
      error: state.heldCents > 0
        ? `Only ${state.remainingCents} cents remain collectable on this quote: ${state.paidCents} cents have been paid and ${state.heldCents} cents are still clearing`
        : `Only ${state.remainingCents} cents remain on this quote's deposit; ${state.paidCents} cents have already been paid`,
      code: "amount_exceeds_remaining_deposit",
      required_cents: state.requiredCents,
      paid_cents: state.paidCents,
      in_flight_cents: state.heldCents,
      remaining_cents: state.remainingCents,
    });
  }
  return requested;
}

/**
 * The card surcharge, read and never assumed.
 *
 * A discarded error and a `?? 3` fallback together mean an unreachable settings
 * row silently adds 3% to a homeowner's deposit. Every tenant in this project
 * has cc_surcharge_pct = 0.00; the default was never theirs.
 */
async function readSurchargePct(supabaseAdmin: AdminClient, companyId: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("company_settings")
    .select("cc_surcharge_pct")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) {
    console.error("[collect-deposit] surcharge lookup failed", { companyId, error });
    throw new Error("Could not read the card surcharge setting; deposit not attempted");
  }
  return Number(data?.cc_surcharge_pct ?? 0) / 100;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Authenticate the requesting user (business owner/admin) and resolve the
    // tenant they act for. The service-role client below bypasses RLS, so every
    // query has to carry company_id explicitly.
    const caller = await requireTenant(req);
    const supabaseAdmin = caller.supabase;

    // Only admins/managers may originate a charge against a quote.
    const allowed = caller.legacyRole === "admin" || caller.legacyRole === "manager";
    if (!allowed) {
      return json({ error: "Not authorized to collect payments" }, 403);
    }

    const body = await req.json();
    const {
      action,
      quote_id,
      amount_cents,
      customer_email,
      customer_name,
      description,
      payment_method_type,
      payment_method,
      save_payment_method,
    } = body;
    if (!quote_id) throw new Error("quote_id is required");

    // ── Derive everything server-side from the quote; never trust the client ──
    const state = await loadDepositState(supabaseAdmin, caller.companyId, quote_id);
    refuseIfNothingRemains(state);
    const chargeCents = resolveChargeCents(state, amount_cents);
    if (chargeCents <= 0) throw new Error("Nothing to charge for this quote");

    const CC_SURCHARGE_PCT = await readSurchargePct(supabaseAdmin, caller.companyId);
    const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");

    // ════════════════════════════════════════════════════════════════════════
    // RECORD A MANUAL DEPOSIT — cash, cheque, a card run on the office terminal
    // ════════════════════════════════════════════════════════════════════════
    //
    // THE SERVER IS THE BOUNDARY, AND THIS PATH DID NOT HAVE ONE.
    //
    // CollectDeposit.tsx used to insert the paid invoice, its line items and
    // the ledger credit straight from the browser through RLS. Every guard on
    // that path — "is anything outstanding", "does this exceed the remainder",
    // and the re-read that closed the stale-cache window — ran in the component
    // that was about to do the writing. A client that is out of date, tampered
    // with, or simply looking at a React Query cache from before the customer
    // paid in the portal could take the deposit again, and nothing downstream
    // would notice. The Stripe path never had that problem because THIS
    // function recomputes required/paid/held/remaining and answers 409.
    //
    // So the manual path comes through here as well now, and it is judged by
    // exactly the same arithmetic as the checkout path, on the same read, in
    // the same request. The screen keeps its client-side checks — they give the
    // office an instant, specific message — but they are a convenience now, not
    // the guard.
    if (action === "record_manual_deposit") {
      const methodKey = String(payment_method ?? "other");
      const method = MANUAL_PAYMENT_METHODS[methodKey];
      if (!method) {
        return json({ error: `Unknown payment method "${methodKey}"`, code: "unknown_payment_method" }, 400);
      }
      const surchargeCents = method.isCard ? Math.round(chargeCents * CC_SURCHARGE_PCT) : 0;

      const idPrefix = String(state.quote.id).slice(0, 8).toUpperCase();
      // The description all four routes' guards search on. It must keep this
      // shape: depositDescriptionMatcher in client-portal, the matcher in
      // loadDepositState above and the one in CollectDeposit.tsx all decide
      // "has this quote's deposit been paid?" by reading it.
      const depositDescription = `Deposit for Quote #${idPrefix}`;

      // ── amount_paid is the BASE deposit, NOT base + card surcharge ──
      //
      // The two records of one payment used to disagree by exactly the fee:
      // this row was written with amount_due = amount_paid = base + surcharge
      // while the ledger credit below used base alone. Both are read as "how
      // much of this deposit has been paid" — loadDepositState takes
      // max(ledger, sum(amount_paid)) precisely to reconcile them — so a card
      // deposit at 3% wrote 10300 into one and 10000 into the other for a
      // requirement of 10000, and max() then reported the deposit as
      // OVER-paid. InvoiceCreate deducts deposit_paid_cents from the job total,
      // so the customer was discounted the $3.00 fee they had just paid.
      //
      // Base-only is also what every OTHER writer of a deposit invoice does:
      // stripe-webhook credits `Number(metadata.base_amount_cents)` into both
      // columns for a checkout that charged base + surcharge, and
      // client-portal's confirm_deposit_payment does the same. The surcharge is
      // a processor fee, not credit against what the quote asks for.
      //
      // The trade, stated plainly: the fee no longer appears as a line item on
      // this invoice, so the invoice totals the deposit rather than the cash
      // taken. It is recorded in `notes` instead. Every tenant on this platform
      // is at cc_surcharge_pct = 0.00 today, so nothing changes in practice —
      // but the two records now agree by construction rather than by luck.
      const notes = surchargeCents > 0
        ? `Manual payment via ${method.label} — plus a ${surchargePctLabel}% card processing fee of $${(surchargeCents / 100).toFixed(2)} collected on top (a processor fee, not deposit credit)`
        : `Manual payment via ${method.label}`;

      const { data: invoice, error: invoiceErr } = await supabaseAdmin
        .from("invoices")
        .insert({
          // EXPLICIT. invoices.company_id is NOT NULL DEFAULT auth_company_id(),
          // which is NULL under the service role this function runs as, so
          // omitting it raises 22004 from the set_company_id() trigger.
          company_id: caller.companyId,
          customer_id: state.quote.customer_id,
          property_id: state.quote.property_id,
          amount_due: chargeCents,
          // subtotal_cents is derived by nothing (no trigger, not generated); a writer that leaves it 0 understates the first report that sums it.
          subtotal_cents: chargeCents,
          amount_paid: chargeCents,
          status: "paid",
          paid_at: new Date().toISOString(),
          issued_at: new Date().toISOString(),
          description: depositDescription,
          notes,
          created_by: caller.userId,
        })
        .select("id, invoice_number")
        .maybeSingle();
      if (invoiceErr) {
        console.error("[collect-deposit] manual deposit invoice insert failed; NOTHING was recorded", {
          companyId: caller.companyId, quoteId: quote_id, chargeCents, error: invoiceErr,
        });
        throw new Error(`The deposit could not be recorded: ${invoiceErr.message}`);
      }
      if (!invoice) {
        throw new Error("The deposit invoice was written but no row came back; nothing further was recorded");
      }

      // InvoiceDetail computes the subtotal by summing line_items.amount — it
      // does NOT read invoices.amount_due — so an invoice with no line items
      // renders a $0.00 subtotal against its real total. The amount here equals
      // amount_due above, which is what keeps the receipt internally consistent.
      const { error: lineErr } = await supabaseAdmin.from("invoice_line_items").insert({
        company_id: caller.companyId,
        invoice_id: invoice.id,
        description: depositDescription,
        quantity: 1,
        unit_amount: chargeCents,
        amount: chargeCents,
      });
      if (lineErr) {
        console.error("[collect-deposit] manual deposit invoice recorded but its LINE ITEM was not", {
          companyId: caller.companyId, invoiceId: invoice.id, chargeCents, error: lineErr,
        });
        throw new Error(`Invoice #${invoice.invoice_number} saved but its line item did not: ${lineErr.message}`);
      }

      // Invoices carry no quote_id, so the quote row itself is the ledger for
      // how much deposit has been collected.
      //
      // Credited from the RECONCILED figure (state.paidCents), not from
      // quotes.deposit_paid_cents alone. When the ledger is behind the deposit
      // invoices — the state max() exists for — adding to the stale column
      // would leave it stale for ever, and every later reader that trusts it
      // (InvoiceCreate deducts it from the job total) would under-credit the
      // customer. Writing max(ledger, invoices) + this payment repairs the
      // column on the way past.
      //
      // The affected ROW COUNT is checked: a PostgREST UPDATE that matches no
      // row is a SUCCESS in Postgres, and this is the only ledger write.
      const { data: ledgerRows, error: ledgerErr } = await supabaseAdmin
        .from("quotes")
        .update({ deposit_paid_cents: state.paidCents + chargeCents })
        .eq("id", quote_id)
        .eq("company_id", caller.companyId)
        .select("id, deposit_paid_cents");
      if (ledgerErr) {
        console.error("[collect-deposit] manual deposit invoice recorded but the ledger credit FAILED", {
          companyId: caller.companyId, quoteId: quote_id, invoiceId: invoice.id, chargeCents, error: ledgerErr,
        });
        throw new Error(`Invoice #${invoice.invoice_number} saved but the quote's deposit balance was not updated: ${ledgerErr.message}`);
      }
      if (!ledgerRows || ledgerRows.length === 0) {
        console.error("[collect-deposit] manual deposit ledger UPDATE matched NO ROWS", {
          companyId: caller.companyId, quoteId: quote_id, invoiceId: invoice.id, chargeCents,
        });
        throw new Error(`Invoice #${invoice.invoice_number} saved but the quote's deposit balance matched no row and was not updated`);
      }

      return json({
        recorded: true,
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        amount_cents: chargeCents,
        surcharge_cents: surchargeCents,
        deposit_paid_cents: ledgerRows[0].deposit_paid_cents,
        required_cents: state.requiredCents,
        remaining_cents: Math.max(0, state.remainingCents - chargeCents),
      });
    }

    // ════════════════════════════════════════════════════════════════════════
    // STRIPE CHECKOUT — the office sends the customer a hosted payment page
    // ════════════════════════════════════════════════════════════════════════
    const isCard = payment_method_type !== "us_bank_account";
    const surchargeCents = isCard ? Math.round(chargeCents * CC_SURCHARGE_PCT) : 0;

    // The homeowner's deposit belongs to the pool company, so it is charged on
    // THEIR connected account -- never the platform's. Throws
    // ConnectNotReadyError (409) if they have not finished onboarding, which is
    // the correct answer: we cannot take this money on their behalf yet.
    //
    // This also replaces `new Stripe(env || "")`, which throws an opaque
    // "Neither apiKey nor config.authenticator provided" on a missing key.
    const stripe = await connectedStripe(supabaseAdmin, caller.companyId);

    // ── "Save card for future use" (QT-20) ──
    //
    // A kept card lives on the Stripe customer this session names, and the
    // portal wallet finds that customer by the email on the client's row. So
    // when the office asks to keep the card, the customer is found by the row
    // read here, inside the tenant, and not by the address the browser sent.
    // A session that keeps nothing reads nothing and is built as it always was.
    let payerRow: { name: string | null; email: string | null } | null = null;
    if (save_payment_method === true && payment_method_type === "card") {
      const { data: payer, error: payerErr } = await supabaseAdmin
        .from("customers")
        .select("name, email")
        .eq("id", state.quote.customer_id)
        .eq("company_id", caller.companyId)
        .maybeSingle();
      if (payerErr) {
        console.error("[collect-deposit] Could not read the client; no checkout was created", {
          companyId: caller.companyId, quoteId: quote_id, error: payerErr,
        });
        throw new Error("Could not read the client; no checkout was created");
      }
      payerRow = payer ?? null;
    }
    const cardSave = depositCardSave({
      saveRequested: save_payment_method,
      paymentMethodType: payment_method_type,
      payer: payerRow,
      requestEmail: customer_email,
      requestName: customer_name,
    });

    // Find or create Stripe customer
    let customerId: string | undefined;
    if (cardSave.lookupEmail) {
      const customers = await stripe.customers.list({ email: cardSave.lookupEmail, limit: 1 });
      if (customers.data.length > 0) {
        customerId = customers.data[0].id;
      } else {
        const newCustomer = await stripe.customers.create({
          email: cardSave.lookupEmail,
          name: cardSave.lookupName || undefined,
        });
        customerId = newCustomer.id;
      }
    }

    // Stripe keeps the card only when asked to on the session, and there has to
    // be a customer to keep it on. stripe-webhook records it in
    // customer_payment_methods once the deposit settles, from the metadata below.
    const savePaymentMethod = cardSave.save && !!customerId;

    // Legacy host, hard-coded. This is the base for the Stripe Checkout
    // success_url and cancel_url below: a request without an Origin header
    // returned the customer to the pre-rename domain immediately after their
    // deposit was taken.
    const origin = req.headers.get("origin") || appUrl();

    // Determine payment method types based on request
    const paymentMethodTypes = payment_method_type === "us_bank_account"
      ? ["us_bank_account"]
      : payment_method_type === "card"
        ? ["card"]
        : ["card", "us_bank_account"];

    // Create a one-time checkout session for the deposit.
    // Params built ONCE into a named object so the thing hashed for the
    // idempotency key and the thing sent to Stripe cannot drift apart.
    const sessionParams = {
      customer: customerId,
      customer_email: customerId ? undefined : cardSave.lookupEmail,
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: chargeCents,
            product_data: {
              name: description || `Deposit for Quote`,
              description: `Quote ${String(quote_id).slice(0, 8).toUpperCase()}`,
            },
          },
          quantity: 1,
        },
        ...(surchargeCents > 0 ? [{
          price_data: {
            currency: "usd",
            unit_amount: surchargeCents,
            product_data: {
              name: `Credit Card Processing Fee (${surchargePctLabel}%)`,
              description: "Avoid this fee by paying with bank account (ACH).",
            },
          },
          quantity: 1,
        }] : []),
      ],
      mode: "payment",
      payment_method_types: paymentMethodTypes,
      // Spread only when the card is kept, so a session that keeps nothing has
      // exactly the params, and so the idempotency fingerprint, it always had.
      ...(savePaymentMethod ? { payment_intent_data: { setup_future_usage: "off_session" as const } } : {}),
      success_url: `${origin}/quotes/${quote_id}?deposit=success`,
      cancel_url: `${origin}/quotes/${quote_id}/collect-deposit`,
      metadata: {
        quote_id,
        type: "quote_deposit",
        base_amount_cents: String(chargeCents),
        expected_deposit_cents: String(state.requiredCents),
        // What the ledger said when this checkout was created. The webhook
        // credits deposit_paid_cents on the way back in; recording the figure
        // the cap was computed from makes a double-take reconstructable.
        deposit_paid_cents_at_checkout: String(state.paidCents),
        // And what was already CLEARING. When this session is the one that
        // later turns out to have double-collected, this is the number that
        // says whether the guard saw the in-flight money or not.
        deposit_in_flight_cents_at_checkout: String(state.heldCents),
        remaining_deposit_cents: String(state.remainingCents),
        surcharge_cents: String(surchargeCents),
        // What stripe-webhook needs to record the kept card: the client, from
        // the quote, and this tenant, from the caller. Never from the request.
        ...(savePaymentMethod ? { save_pm: "1", customer_id: state.quote.customer_id, company_id: caller.companyId } : {}),
      },
    };
    const depositSessionKey = `quote-deposit-${quote_id}-${await paramsFingerprint(sessionParams)}`;
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey: depositSessionKey });
    } catch (e) {
      // Unreachable once the key is derived from the params, so reaching it
      // means the fingerprint itself is wrong. Say so loudly and still give the
      // office user a checkout link rather than a red toast on a deposit they
      // are trying to collect with the customer on the phone.
      if (!isIdempotencyConflict(e)) throw e;
      console.error("[collect-deposit] deposit session idempotency key collided even though it is derived from the params; retrying without it", {
        quoteId: quote_id, key: depositSessionKey, error: e instanceof Error ? e.message : String(e),
      });
      session = await stripe.checkout.sessions.create(sessionParams);
    }

    return json({ url: session.url }, 200);
  } catch (error) {
    if (error instanceof DepositRefusal) {
      // Not an error condition — the guard doing its job. Logged at info so a
      // legitimate refusal does not read as a fault in the logs.
      console.log("[collect-deposit] refused:", error.body);
      return json(error.body, error.status);
    }
    console.error("Error creating deposit checkout:", error);
    if (error instanceof ConnectNotReadyError) {
      // 409 with a code so the quote screen can prompt the owner to connect
      // Stripe, rather than showing the homeowner a generic failure.
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof TenantAuthError) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: (error as Error).message }, 500);
  }
});
