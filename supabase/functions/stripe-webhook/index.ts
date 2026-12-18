import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { checkoutOutcome, failedPaymentNote, inFlightPaymentNote } from "./checkout-outcome.ts";
import { invokeFunction } from "../_shared/invoke-function.ts";
import { depositDescriptionMatcher, DEPOSIT_DESCRIPTION_PREFILTER } from "../_shared/deposit-matcher.ts";
import { isDepositInvoiceDescription, pickRefundedDepositQuote, type RefundableQuote } from "../_shared/deposit-refund.ts";
import {
  type DepositInvoiceRow,
  judgeDepositCapture,
  overCaptureNote,
  reconcileDepositPaid,
} from "../_shared/deposit-reconciliation.ts";
import { heldPaymentNotice, settledPaymentDisposition } from "../_shared/invoice-payable.ts";
// The allocation list a Collect Payment checkout carries. Shared with
// manage-invoices, which writes it, and with the in-flight scan, which reads it
// off the link's PaymentIntent, so that no two copies of the parsing can
// disagree about which invoices a batch covers.
import { parseBatchAllocations } from "../_shared/batch-allocations.ts";
import { disputeOpenedStaffNote, paymentFailedStaffNote, withNoteLine } from "../_shared/invoice-notes.ts";
import { type PaymentEmails, sendPaymentEmails } from "../_shared/payment-emails.ts";
import { approveQuoteForPaidDeposit } from "../_shared/quote-deposit-approval.ts";
import { hostedInvoiceSettlement } from "../_shared/hosted-invoice-payments.ts";
import { bookHostedInvoicePayments, readHostedInvoiceLedger } from "../_shared/hosted-invoice-ledger.ts";
import { decideIntentCredit, type IntentLedgerRow } from "../_shared/intent-credit.ts";
// What a quote's deposit asks for, never more than the quote total. The one
// rule every deposit reader uses (QT-06); do not reintroduce a local copy.
import { requiredDepositCents } from "../_shared/quote-deposit.ts";
import {
  invoiceAfterRefund,
  invoiceShareOfRefund,
  ledgerRefundStatus,
  planChargeRefund,
  refundDeltaNetOfUnapplied,
  type RefundStep,
  SURCHARGE_LINE_PREFIX,
  surchargeOnInvoiceFrom,
  unappliedLedgerCents,
} from "../_shared/refund-ledger.ts";
import { retainPaymentMethodTenant, savedPaymentMethodRow } from "../_shared/checkout-payment-method.ts";
import {
  enrollmentFields,
  enrollmentFromCheckout,
  SUBSCRIPTION_INVITE_TYPE,
  toSubStatus,
} from "../_shared/subscription-enrollment.ts";

// Constructed lazily. Stripe v18 throws "Neither apiKey nor config.authenticator
// provided" when handed an empty string, and at module scope that crash takes the
// whole worker down with an opaque 500 before any handler runs — which is exactly
// what happened when STRIPE_SECRET_KEY was unset. Built per request instead, so a
// missing secret is a clear error response rather than a dead function.
let _stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (_stripe) return _stripe;
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  _stripe = new Stripe(key, { apiVersion: "2025-08-27.basil" });
  return _stripe;
}

const supabase = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
);

/**
 * ── THE CASH-LEDGER ROW FOR A SETTLED DEPOSIT ──
 *
 * The `md.invoice_id` branch of payment_intent.succeeded has always written a
 * payments row. The DEPOSIT branch never did, and neither did client-portal's
 * confirm_deposit_payment — so a portal deposit produced an invoice, a quote
 * ledger credit, and NOTHING in public.payments. Measured against real Stripe:
 * three successful portal deposits, zero payments rows.
 *
 * It is not a reporting hole — Reports.tsx takes revenue from
 * invoices.amount_paid — but `payments.refunded_cents` is the only refund term
 * in the codebase, and manage-invoices' refund path finds the rows to decrement
 * BY INVOICE. A refund against a deposit with no payments row therefore had
 * nothing to decrement and left the books reading fully collected.
 *
 * Both writers write it now, exactly as they both write the deposit invoice,
 * because either one can be the one that is lost: this handler is the only
 * writer that exists for an ACH debit that settles days after the browser has
 * gone, and the portal's confirm is the only one that runs when a webhook is
 * delayed, dropped, or pointed at the wrong signing secret.
 *
 * What arbitrates between them is `stripe_charge_id` and
 * payments_stripe_charge_uk — UNIQUE (company_id, stripe_charge_id) WHERE the
 * id is NOT NULL. A PaymentIntent has exactly one successful charge, so the
 * second writer to arrive takes a 23505 and stops. There is deliberately NO
 * unique index on stripe_payment_intent_id and there must not be one: the batch
 * checkout path above writes one payments row PER INVOICE, all carrying the
 * same session PaymentIntent. The pre-insert read covers the only case the
 * index cannot — a settled intent whose latest_charge is null.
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
  // payments.customer_id is NOT NULL — the same guard the invoice branch uses.
  if (!args.customerId) {
    console.error(
      `payments row NOT written for deposit ${args.intentId}: no customer_id (the column is NOT NULL)`,
      { companyId: args.companyId },
    );
    return;
  }
  if (!args.invoiceId) {
    console.error(
      `Deposit cash-ledger row for ${args.intentId} has NO invoice_id; a refund against it will not find it`,
      { companyId: args.companyId, customerId: args.customerId },
    );
  }
  const { data: booked, error: bookedErr } = await supabase
    .from("payments")
    .select("id")
    .eq("company_id", args.companyId)
    .eq("stripe_payment_intent_id", args.intentId)
    .limit(1);
  // A discarded error would read as "not booked yet" and put a second row in
  // the cash ledger for one payment. Skip and say so — the invoice and the
  // quote ledger are already correct.
  if (bookedErr) {
    console.error(
      `Could not check the payments ledger for deposit ${args.intentId}; NOT inserting a payment row`,
      bookedErr,
    );
    return;
  }
  if (booked && booked.length > 0) {
    console.log(`Deposit ${args.intentId} already in the payments ledger`);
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
    notes: args.isAch ? "Deposit settled by bank transfer (Stripe)" : "Deposit paid by client in the customer portal",
    stripe_payment_intent_id: args.intentId,
    stripe_charge_id: args.chargeId,
  });
  if (payErr && payErr.code === "23505") {
    console.log(`Deposit charge ${args.chargeId} already in the payments ledger — skipping`);
  } else if (payErr) {
    console.error(
      `DEPOSIT SETTLED BUT NOT IN THE CASH LEDGER — a refund against ${args.intentId} will have no payments row to decrement`,
      payErr,
    );
  }
}

/**
 * ── FINDING THE INVOICE A STRIPE PAYMENT LANDED ON ──
 *
 * `charge.refunded`, `charge.dispute.created` and `payment_intent.payment_failed`
 * each looked their invoice up with `.eq("stripe_invoice_id", paymentIntentId)`
 * and nothing else. Only ONE writer in this project ever sets that column to a
 * PaymentIntent id: the checkout settle path. The two PaymentIntent writers —
 * this file's `payment_intent.succeeded` and client-portal's
 * `confirm_deposit_payment` — set `stripe_payment_intent_id` and leave
 * `stripe_invoice_id` NULL.
 *
 * MEASURED on the volume tenant with a row written using client-portal's exact
 * column list: `stripe_invoice_id = pi_...` returns 0 rows,
 * `stripe_payment_intent_id = pi_...` returns 1. So a refund or a CHARGEBACK on
 * any portal-settled deposit found nothing, and — because all three handlers
 * were `else if (invoices && invoices.length > 0)` with no `else` — was recorded
 * nowhere and did not even log. A dispute carries a response deadline; silence
 * is the expensive answer.
 *
 * ── Scoped, and not by "Stripe ids are globally unique" ──
 *
 * `p_company_id` is applied whenever Stripe told us which connected account the
 * event came from. That argument was already rejected once in this file, at the
 * deposit dedup read: an unscoped read in a handler where RLS is OFF is a defect
 * whether or not today's key space happens to save it, and one of these reads
 * drives an `amount_paid` UPDATE.
 *
 * Two sequential `.eq()` reads rather than one PostgREST `.or()`: the id is
 * interpolated into `.or()`'s own filter grammar, whose delimiters (`,` `.` `(`)
 * a Stripe id is not guaranteed for ever to avoid, and building a filter string
 * out of a value is the shape of bug this file keeps finding. Two round trips is
 * a fair price on an event that arrives seconds apart at most.
 *
 * ── Why THUNKS, and why the callers build their own queries ──
 *
 * The obvious shape — one helper taking a `columns: string` and looping over the
 * two column names — makes both the select list and the filter column
 * NON-LITERAL, and `npm run schema:audit` then reports the query as "not
 * statically resolvable ... NOT checked". That check is the only thing standing
 * between a typo'd column name and a money handler that reads nothing, so the
 * caller keeps its literals and hands this function two ready-made reads.
 * `() => builder` rather than the builder itself so that "the second read only
 * happens if the first found nothing" is a fact about the code, not a fact about
 * whether PostgrestBuilder is lazy.
 */
async function firstInvoiceMatch<Row>(
  attempts: ReadonlyArray<
    readonly [
      matchedOn: "stripe_payment_intent_id" | "stripe_invoice_id",
      run: () => PromiseLike<{ data: Row[] | null; error: unknown }>,
    ]
  >,
): Promise<{ data: Row | null; error: unknown; matchedOn: "stripe_payment_intent_id" | "stripe_invoice_id" | null }> {
  for (const [matchedOn, run] of attempts) {
    const { data, error } = await run();
    // A failed read is NOT "no invoice". Stop and report it: the caller must be
    // able to tell "this charge belongs to nobody here" from "we could not look".
    if (error) return { data: null, error, matchedOn: null };
    if (data && data.length > 0) return { data: data[0], error: null, matchedOn };
  }
  return { data: null, error: null, matchedOn: null };
}

/**
 * ── UN-CREDITING A REFUNDED DEPOSIT ──
 *
 * `quotes.deposit_paid_cents` had FOUR writers — client-portal:1172,
 * collect-deposit:500, and this file at the checkout and PaymentIntent settle
 * paths — and every one of them was `+`. No decrement existed anywhere in src/
 * or supabase/. `charge.refunded` moved `invoices.amount_paid` and never touched
 * the quote.
 *
 * Because every guard took `max(ledger, invoiceSum)`, the stale ledger then
 * OUTVOTED the refund. MEASURED on the volume tenant, quote #900101: deposit
 * invoice at amount_paid 0 / status refunded, ledger still 10000, and
 * collect-deposit's manual path, its checkout path and client-portal's
 * create_deposit_payment_intent all answered "already paid". The quote was
 * permanently uncollectable and the final invoice would have deducted a deposit
 * the customer no longer had. A figure that only ever goes up is not a ledger.
 *
 * ── Why a DELTA and not a re-derivation ──
 *
 * `invoices` has no quote_id — verified live, the column does not exist — so the
 * only link from a deposit invoice back to its quote is the free-text
 * description. Re-deriving the whole balance from a fuzzy key risks zeroing a
 * real deposit when the matcher misses one row. The delta is exact and it can
 * only ever move the ledger DOWN: this handler already knows what amount_paid
 * was before it wrote and what it wrote, and their difference is precisely the
 * money that went back.
 *
 * ── Two writers, one decrement ──
 *
 * manage-invoices refund_charge records the same refund and has a twin of this
 * function. Whichever writer moves payments.refunded_cents calls its own, with
 * what its invoice write applied, and the other finds the refund recorded and
 * calls nothing (IP-05). The UPDATE below is a compare-and-set, so two refunds
 * against one customer's deposits cannot both write from one read.
 *
 * ── Ambiguity refuses ──
 *
 * The quote is found by running the canonical matcher over this customer's
 * quotes. Exactly one match decrements. Zero or several logs loudly and writes
 * nothing: guessing which quote to debit is worse than a stale ledger, which the
 * reconciliation in _shared/deposit-reconciliation.ts already reads correctly
 * off the refunded invoice row itself.
 */
async function uncreditRefundedDeposit(opts: {
  companyId: string | null;
  customerId: string | null;
  description: string | null;
  refundedCents: number;
  invoiceId: string;
  context: Record<string, unknown>;
}): Promise<void> {
  const { companyId, customerId, description, refundedCents, invoiceId, context } = opts;
  if (refundedCents <= 0) return;
  // Only deposit invoices carry a quote ledger. An ordinary invoice refund has
  // nothing to un-credit and must not go looking.
  if (!isDepositInvoiceDescription(description)) return;
  if (!companyId || !customerId) {
    console.error(
      `charge.refunded: a deposit invoice was refunded ${refundedCents} cents but its tenant or customer is unknown, so quotes.deposit_paid_cents was NOT decremented`,
      { invoiceId, companyId, customerId, ...context },
    );
    return;
  }

  // Row count CHECKED, and COMPARE AND SET on the figure the pick was made from:
  // two refunds against one customer's deposits must not both write from the
  // same read and lose a decrement. Zero rows means the quote moved; read and
  // pick again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: quotes, error: quotesErr } = await supabase
      .from("quotes")
      .select("id, quote_number, deposit_paid_cents")
      .eq("company_id", companyId)
      .eq("customer_id", customerId);
    if (quotesErr) {
      console.error(
        `charge.refunded: could not load this customer's quotes, so the ${refundedCents}-cent refund on deposit invoice ${invoiceId} is NOT un-credited from quotes.deposit_paid_cents`,
        { invoiceId, companyId, customerId, error: quotesErr, ...context },
      );
      return;
    }
    // EXACTLY ONE quote, or nothing is written. The pick and the arithmetic are
    // _shared/deposit-refund.ts, pinned by src/test/edge-money/deposit-refund.test.ts.
    const pick = pickRefundedDepositQuote((quotes || []) as RefundableQuote[], description, refundedCents);
    if (pick.kind !== "match") {
      const matched = pick.kind === "ambiguous" || pick.kind === "no_match" ? pick.quoteIds : [];
      console.error(
        `charge.refunded: deposit invoice ${invoiceId} was refunded ${refundedCents} cents but its description matches ${matched.length} quotes, so no deposit ledger was decremented — the quote will keep reporting the refunded deposit as paid`,
        { invoiceId, description, companyId, customerId, matchedQuoteIds: matched, ...context },
      );
      return;
    }

    const quote = pick.quote;
    const next = pick.nextDepositPaidCents;
    const ledgerUpdate = supabase
      .from("quotes")
      .update({ deposit_paid_cents: next })
      .eq("id", quote.id)
      .eq("company_id", companyId);
    if (quote.deposit_paid_cents == null) {
      ledgerUpdate.is("deposit_paid_cents", null);
    } else {
      ledgerUpdate.eq("deposit_paid_cents", quote.deposit_paid_cents);
    }
    const { data: rows, error: ledgerErr } = await ledgerUpdate.select("id, deposit_paid_cents");
    if (ledgerErr) {
      console.error(
        `charge.refunded: quotes.deposit_paid_cents was NOT decremented for quote ${quote.id} after a ${refundedCents}-cent refund; the quote still reports the deposit as paid`,
        { invoiceId, error: ledgerErr, ...context },
      );
      return;
    }
    if (rows && rows.length > 0) {
      console.log(
        `Quote ${quote.id} deposit ledger decremented ${refundedCents} cents after a refund (now ${rows[0].deposit_paid_cents})`,
      );
      return;
    }
  }
  console.error(
    `charge.refunded: the deposit ledger UPDATE kept matching NO ROWS for this customer's quotes in company ${companyId}; a ${refundedCents}-cent refund is NOT un-credited, so quotes.deposit_paid_cents was NOT decremented`,
    { invoiceId, ...context },
  );
}

/**
 * ── TAKING A REFUND OFF AN INVOICE, BY ITS DIFFERENCE ──
 *
 * charge.refunded calls this only once the payments ledger records the refund
 * (or, with no ledger row, once the event itself says what is new), so it
 * applies a DELTA and never recomputes the invoice from one charge. That
 * recompute is what erased an invoice's other payments (IP-05).
 *
 * Compare and set on the totals it read: a payment or an office refund landing
 * in between is read again, not overwritten. It NEVER throws. The ledger has
 * already moved when it runs, so a redelivery would find the refund recorded and
 * repair nothing; a failure is logged for a human instead, and null tells the
 * caller not to un-credit a deposit for a write that did not happen.
 *
 * `refunding` (XC-06 review) is the ledger step of a payments row LINKED to
 * this invoice, already moved. A hosted-invoice payment on an invoice another
 * route had already paid is booked linked without ever raising amount_paid, so
 * what this invoice's ledger holds beyond amount_paid goes back first
 * (_shared/refund-ledger.ts unappliedLedgerCents). The invoice is read before
 * its ledger, for the reason manage-invoices applyRefundToInvoice gives. The
 * no-row branch passes no step: that charge's money is in no ledger row.
 */
async function applyRefundDeltaToInvoice(opts: {
  invoiceId: string;
  companyId: string;
  delta: { paidDeltaCents: number; dueDeltaCents: number };
  refunding?: RefundStep;
  context: Record<string, unknown>;
}): Promise<{ company_id: string; customer_id: string | null; description: string | null; appliedBaseCents: number } | null> {
  const { invoiceId, companyId, delta, refunding, context } = opts;
  const unapplied = `LEDGER RECORDS THE REFUND BUT INVOICE ${invoiceId} WAS NOT DECREMENTED BY ${delta.paidDeltaCents} CENTS - reconcile by hand`;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data: inv, error: readErr } = await supabase
        .from("invoices")
        .select("id, company_id, customer_id, amount_due, amount_paid, description")
        .eq("id", invoiceId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (readErr) {
        console.error(unapplied, { ...context, error: readErr });
        return null;
      }
      if (!inv) {
        console.error(unapplied, { ...context, reason: `invoice not found in company ${companyId}` });
        return null;
      }
      let netDelta = delta;
      if (refunding) {
        // Not guessed past: without this invoice's ledger the refund could take
        // another payment's money off the invoice, so nothing is applied.
        const { data: ledgerRows, error: ledgerRowsErr } = await supabase
          .from("payments")
          .select("id, amount_cents, net_cents, refunded_cents, status")
          .eq("company_id", companyId)
          .eq("invoice_id", invoiceId);
        if (ledgerRowsErr) {
          console.error(unapplied, { ...context, error: ledgerRowsErr });
          return null;
        }
        const uncounted = unappliedLedgerCents(inv.amount_paid, ledgerRows || [], refunding);
        netDelta = refundDeltaNetOfUnapplied(delta, uncounted);
        if (uncounted > 0) {
          console.log(
            `charge.refunded: invoice ${invoiceId} never counted ${uncounted} cents of its ledger (paid more than once); ${delta.paidDeltaCents - netDelta.paidDeltaCents} cents of this refund give that back and do not come off amount_paid`,
            { ...context },
          );
        }
      }
      const next = invoiceAfterRefund(inv, netDelta);
      if (next.kind === "no_change") {
        return { company_id: inv.company_id, customer_id: inv.customer_id, description: inv.description, appliedBaseCents: 0 };
      }
      // `partially_refunded`, not `partial_refund`: the latter is not a member of
      // invoice_status, and every partial refund's whole UPDATE once died on it
      // with 22P02 while full refunds worked.
      const { data: written, error: writeErr } = await supabase
        .from("invoices")
        .update({ amount_paid: next.amount_paid, amount_due: next.amount_due, status: next.status })
        .eq("id", invoiceId)
        .eq("company_id", companyId)
        .eq("amount_paid", inv.amount_paid)
        .eq("amount_due", inv.amount_due)
        .select("id");
      if (writeErr) {
        console.error(unapplied, { ...context, error: writeErr });
        return null;
      }
      if (written && written.length > 0) {
        console.log(
          `Invoice ${invoiceId} refunded ${netDelta.paidDeltaCents} cents (amount_paid now ${next.amount_paid}, status ${next.status})`,
        );
        return {
          company_id: inv.company_id,
          customer_id: inv.customer_id,
          description: inv.description,
          appliedBaseCents: next.appliedBaseCents,
        };
      }
    }
    console.error(unapplied, { ...context, reason: "the invoice kept changing under the write" });
    return null;
  } catch (e) {
    console.error(unapplied, { ...context, reason: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/**
 * ── RE-VALIDATING A DEPOSIT CAPTURE ──
 *
 * Reads what the quote still owed at the instant a capture landed, EXCLUDING
 * this capture's own invoice and its own hold. See
 * _shared/deposit-reconciliation.ts `judgeDepositCapture` for what is done with
 * the answer and why.
 *
 * Fails OPEN into `null`, never into a number. This runs after the money has
 * already moved at Stripe, so it cannot refuse anything — and a failed read that
 * flattened to zero would invent an excess and stamp OVER-COLLECTED on a clean
 * receipt. `null` means "could not check", and the caller says so.
 *
 * ── `alreadyRecorded`, and the false alarm it prevents ──
 *
 * Both capture paths are re-entrant: Stripe redelivers, and client-portal's
 * confirm_deposit_payment writes the SAME row from the browser. On a second run
 * the invoice for this intent already exists and the ledger already carries its
 * credit — and the ledger is a single number, so this intent's own contribution
 * cannot be subtracted back out of it the way its invoice can. Judging that
 * state would report `outstanding 0, excess <the whole capture>` and cry
 * OVER-COLLECTED over one honest payment being seen twice. So when this intent
 * is already in the books, say so and let the caller skip the judgement it has
 * already made.
 */
async function outstandingBeforeCapture(opts: {
  companyId: string;
  customerId: string | null;
  quoteId: string;
  quoteNumber: number | null;
  requiredCents: number;
  ledgerPaidCents: unknown;
  excludeStripePaymentIntentId: string;
}): Promise<{ alreadyPaidCents: number; heldCents: number; alreadyRecorded: boolean } | null> {
  const { companyId, customerId, quoteId, quoteNumber, ledgerPaidCents, excludeStripePaymentIntentId } = opts;
  if (!customerId) return null;
  const { data: depInv, error: depInvErr } = await supabase
    .from("invoices")
    .select("amount_paid, status, description, stripe_payment_intent_id")
    .eq("company_id", companyId)
    .eq("customer_id", customerId)
    .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
  if (depInvErr) {
    console.error("[stripe-webhook] capture re-validation: prior-deposit read failed", { companyId, quoteId, error: depInvErr });
    return null;
  }
  const { data: holdRows, error: holdErr } = await supabase
    .rpc("quote_deposit_holds_in_flight", { p_quote_id: quoteId, p_company_id: companyId });
  if (holdErr) {
    console.error("[stripe-webhook] capture re-validation: in-flight read failed", { companyId, quoteId, error: holdErr });
    return null;
  }
  const matches = depositDescriptionMatcher(quoteId, quoteNumber);
  const mine = (depInv || []).filter((i: { description: string | null }) => matches(i.description));
  const alreadyRecorded = mine.some(
    (i: { stripe_payment_intent_id: string | null }) => i.stripe_payment_intent_id === excludeStripePaymentIntentId,
  );
  const reconciled = reconcileDepositPaid(
    ledgerPaidCents,
    mine.filter((i: { stripe_payment_intent_id: string | null }) =>
      i.stripe_payment_intent_id !== excludeStripePaymentIntentId) as DepositInvoiceRow[],
  );
  const heldCents = (holdRows || [])
    .filter((h: { stripe_object_id: string }) => h.stripe_object_id !== excludeStripePaymentIntentId)
    .reduce((s: number, h: { amount_cents: number | null }) => s + (Number(h.amount_cents) || 0), 0);
  return { alreadyPaidCents: reconciled.paidCents, heldCents, alreadyRecorded };
}

/**
 * ── THE IN-FLIGHT DEPOSIT HOLD ──
 *
 * A deposit is "paid" to every guard in this project only once it has SETTLED:
 * quotes.deposit_paid_cents is credited and a paid deposit invoice exists. ACH
 * puts DAYS between the customer's bank being debited and either of those
 * happening, and until this existed the only trace of that window was a line of
 * free text appended to quotes.notes — which no guard reads. So collect-deposit
 * minted a second checkout, client-portal raised a second charge, and the
 * office screen recorded a third payment, all for one deposit.
 *
 * public.quote_deposit_holds is that missing record, and these three functions
 * are the only things in this file that touch it. Every one of them is fenced
 * on the QUOTE'S OWN company_id, read back off the row — never a company id out
 * of metadata we wrote at checkout time, which is the failure that silently
 * un-credited deposits elsewhere in this handler.
 *
 * A hold is placed when the money actually MOVES (checkout.session.completed
 * with payment_status "unpaid", or payment_intent.processing) and NOT when a
 * checkout page is opened — opening a checkout debits nobody, and holding on it
 * would refuse a legitimate second attempt for no reason.
 */
const DEPOSIT_HOLD_DAYS = 14;

async function depositHoldTenant(
  quoteId: string,
  eventCompanyId: string | null,
  purpose: string,
  context: Record<string, unknown>,
): Promise<{ companyId: string; customerId: string | null } | null> {
  const query = supabase
    .from("quotes")
    .select("id, company_id, customer_id")
    .eq("id", quoteId);
  if (eventCompanyId) query.eq("company_id", eventCompanyId);
  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error(
      `Deposit hold (${purpose}): quote ${quoteId} lookup failed; the hold was NOT ${purpose}`,
      { ...context, error },
    );
    return null;
  }
  if (!data) {
    console.error(
      `Deposit hold (${purpose}): quote ${quoteId} not found${eventCompanyId ? ` in company ${eventCompanyId}` : ""}; the hold was NOT ${purpose}`,
      context,
    );
    return null;
  }
  return {
    companyId: data.company_id as string,
    customerId: (data.customer_id as string | null) ?? null,
  };
}

/**
 * Record that `amountCents` of this quote's deposit has been debited and has
 * not landed. Idempotent by (company_id, stripe_object_id), so a redelivered
 * event re-places the same hold rather than a second one — and the SQL side
 * refuses to re-open a hold that has already settled.
 */
async function placeDepositHold(opts: {
  quoteId: string;
  eventCompanyId: string | null;
  amountCents: number;
  stripeObjectId: string | null;
  stripeObjectKind: "checkout_session" | "payment_intent";
  source: "collect_deposit" | "client_portal" | "stripe_webhook";
  context: Record<string, unknown>;
}): Promise<void> {
  const { quoteId, eventCompanyId, amountCents, stripeObjectId, stripeObjectKind, source, context } = opts;
  // Without a Stripe object id there is nothing for the later succeeded/failed
  // event to resolve, and an unresolvable hold is a phantom that would only
  // ever lapse on its expiry. Refuse to create one and say so.
  if (!stripeObjectId) {
    console.error(
      `Deposit hold: no ${stripeObjectKind} id on this event; ${amountCents} cents are in flight for quote ${quoteId} and NOT held — the deposit can be collected again before it settles`,
      context,
    );
    return;
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    console.error(
      `Deposit hold: refusing to hold a non-positive amount (${amountCents}) for quote ${quoteId}`,
      context,
    );
    return;
  }
  const tenant = await depositHoldTenant(quoteId, eventCompanyId, "placed", context);
  if (!tenant) return;
  const { data, error } = await supabase.rpc("place_quote_deposit_hold", {
    p_company_id: tenant.companyId,
    p_quote_id: quoteId,
    p_customer_id: tenant.customerId,
    p_amount_cents: amountCents,
    p_stripe_object_id: stripeObjectId,
    p_stripe_object_kind: stripeObjectKind,
    p_source: source,
    p_hold_days: DEPOSIT_HOLD_DAYS,
  });
  if (error) {
    // LOUD. The money is moving and no route knows about it; whichever guard
    // is consulted next will offer the same deposit again.
    console.error(
      `DEPOSIT IN FLIGHT AND NOT HELD — ${amountCents} cents are clearing for quote ${quoteId} (${stripeObjectId}) and no route will see them`,
      { ...context, error },
    );
    return;
  }
  if (!data) {
    // The conflicting row is no longer pending. That is the CORRECT answer for
    // a late or redelivered in-flight event arriving after settlement, not a
    // failure — re-opening a settled hold would block the next legitimate
    // partial deposit for a fortnight.
    console.log(
      `Deposit hold for ${stripeObjectId} not re-opened: it has already been resolved (quote ${quoteId})`,
    );
    return;
  }
  console.log(
    `Deposit hold placed: ${amountCents} cents in flight on quote ${quoteId} via ${stripeObjectId} (${stripeObjectKind}), expires in ${DEPOSIT_HOLD_DAYS} days`,
  );
}

/**
 * Take the hold back off. `settled` when the money landed and the ledger has
 * been credited — leaving it pending would double-count the same deposit and
 * block a legitimate SECOND partial one. `released` when the bank returned it —
 * nothing was ever credited, so nothing is reversed and the customer is left
 * exactly where they were before they paid.
 *
 * Returning 0 rows is normal (a redelivery, or a card payment that never had a
 * hold) and is logged as such rather than as an error.
 */
async function resolveDepositHold(opts: {
  quoteId: string;
  eventCompanyId: string | null;
  stripeObjectId: string | null;
  resolution: "settled" | "released";
  note: string;
  context: Record<string, unknown>;
}): Promise<void> {
  const { quoteId, eventCompanyId, stripeObjectId, resolution, note, context } = opts;
  if (!stripeObjectId) return;
  const tenant = await depositHoldTenant(quoteId, eventCompanyId, "resolved", context);
  if (!tenant) return;
  const { data, error } = await supabase.rpc("resolve_quote_deposit_hold", {
    p_company_id: tenant.companyId,
    p_stripe_object_id: stripeObjectId,
    p_resolution: resolution,
    p_note: note,
  });
  if (error) {
    // A hold that fails to settle over-blocks: the office is refused a deposit
    // it could legitimately take, until the hold expires. That is the safe
    // direction, but it is still wrong and a human has to know.
    console.error(
      `Deposit hold for ${stripeObjectId} could NOT be marked ${resolution}; it will keep blocking deposits on quote ${quoteId} until it expires`,
      { ...context, error },
    );
    return;
  }
  const rows = Number(data) || 0;
  if (rows === 0) {
    console.log(
      `Deposit hold for ${stripeObjectId}: nothing pending to mark ${resolution} (already resolved, or never held)`,
    );
  } else {
    console.log(`Deposit hold for ${stripeObjectId} marked ${resolution} on quote ${quoteId}`);
  }
}

/**
 * Append one customer-visible line to an INVOICE's notes, once.
 *
 * There are two of these, one per table, with the relation spelled as a LITERAL
 * in every query — deliberately, and not a single `supabase.from(table)` helper.
 * scripts/schema-audit can only validate a query whose relation it can read
 * statically; a dynamic `.from()` drops the query AND its columns out of the
 * audit entirely (it reports them as U_TABLE, "not checked"), which is how a
 * column rename reaches production unnoticed. Two short functions that stay
 * checkable beat one clever one that does not.
 *
 * Both check the affected ROW COUNT. A PostgREST UPDATE that matches no row is
 * a SUCCESS in Postgres, so `if (error)` alone cannot tell a note that landed
 * from one that went nowhere. Both are fenced on the row's OWN company_id, read
 * back off the row rather than taken from metadata we wrote at checkout time.
 */
async function appendNoteToInvoice(
  invoiceId: string,
  companyId: string | null,
  line: string,
  context: Record<string, unknown>,
): Promise<void> {
  const readQuery = supabase
    .from("invoices")
    .select("id, company_id, notes")
    .eq("id", invoiceId);
  if (companyId) readQuery.eq("company_id", companyId);
  const { data: row, error: readErr } = await readQuery.maybeSingle();
  if (readErr) {
    console.error(`Could not read invoice ${invoiceId} to record a payment status; the customer will see no trail of it`, { ...context, error: readErr });
    return;
  }
  if (!row) {
    console.error(`Invoice ${invoiceId} not found${companyId ? ` in company ${companyId}` : ""}; payment status NOT recorded`, context);
    return;
  }
  // withNoteLine is idempotent by substring: this event is redelivered, and
  // payment_intent.processing can write the same line for the same money; both
  // go through inFlightPaymentNote so the strings are identical.
  const next = withNoteLine(row.notes, line);
  if (next === null) {
    console.log(`Invoice ${invoiceId} already carries this payment note — not repeating it`);
    return;
  }
  const { data: noted, error: noteErr } = await supabase
    .from("invoices")
    .update({ notes: next })
    .eq("id", invoiceId)
    .eq("company_id", row.company_id)
    .select("id");
  if (noteErr) {
    console.error(`Could not record the payment status on invoice ${invoiceId}`, { ...context, error: noteErr });
  } else if (!noted || noted.length === 0) {
    console.error(`The payment-status note matched NO ROWS on invoice ${invoiceId} in company ${row.company_id}`, context);
  } else {
    console.log(`Invoice ${invoiceId}: recorded "${line}"`);
  }
}

/**
 * Record a payment problem on an invoice for the OFFICE, once (XC-10).
 *
 * A declined payment's bank reason and a dispute's reason, amount and deadline
 * were appended to the invoice's customer-facing message, which the portal
 * shows the homeowner and the invoice prints. They belong in internal_notes,
 * the office's own column, with the same fencing and row-count check as
 * appendNoteToInvoice.
 *
 * internal_notes arrives with a HELD migration
 * (20260917090000_invoices_internal_notes_and_contract_text.sql). Until it is
 * applied the read answers 42703, and the line goes to an activity_log row on
 * the invoice instead, once. It never falls back to the customer's message.
 * InvoiceDetail's Internal notes card and the activity feed show those rows,
 * so the office still sees a dispute's respond-by date. Apply the migration
 * before (or together with) deploying this function all the same, so the line
 * lives on the invoice row; never deploy this ahead of both the migration and
 * the front end that reads the activity_log rows.
 */
async function appendStaffNoteToInvoice(
  invoiceId: string,
  companyId: string | null,
  line: string,
  context: Record<string, unknown>,
): Promise<void> {
  const readQuery = supabase
    .from("invoices")
    .select("id, company_id, internal_notes")
    .eq("id", invoiceId);
  if (companyId) readQuery.eq("company_id", companyId);
  const { data: row, error: readErr } = await readQuery.maybeSingle();

  if (readErr && readErr.code === "42703") {
    const bareQuery = supabase
      .from("invoices")
      .select("id, company_id")
      .eq("id", invoiceId);
    if (companyId) bareQuery.eq("company_id", companyId);
    const { data: bare, error: bareErr } = await bareQuery.maybeSingle();
    if (bareErr || !bare) {
      console.error(`Could not read invoice ${invoiceId} to log a payment problem for the office; NOT recorded`, {
        ...context,
        line,
        error: bareErr,
      });
      return;
    }
    const { data: logged, error: loggedErr } = await supabase
      .from("activity_log")
      .select("id")
      .eq("company_id", bare.company_id)
      .eq("entity_type", "invoice")
      .eq("entity_id", invoiceId)
      .eq("action", "invoice_payment_problem")
      .eq("entity_label", line)
      .limit(1);
    if (loggedErr) {
      console.error(`Could not check the activity log for invoice ${invoiceId}; payment problem NOT recorded`, {
        ...context,
        line,
        error: loggedErr,
      });
      return;
    }
    if (logged && logged.length > 0) {
      console.log(`Invoice ${invoiceId} already has this payment problem in the activity log — not repeating it`);
      return;
    }
    const { error: logErr } = await supabase.from("activity_log").insert({
      company_id: bare.company_id,
      user_id: null,
      action: "invoice_payment_problem",
      entity_type: "invoice",
      entity_id: invoiceId,
      entity_label: line,
      metadata: context,
    });
    if (logErr) {
      console.error(`Could not log a payment problem for invoice ${invoiceId}; NOT recorded`, { ...context, line, error: logErr });
    } else {
      console.log(`Invoice ${invoiceId}: logged "${line}" for the office (internal_notes is not there yet)`);
    }
    return;
  }
  if (readErr) {
    console.error(`Could not read invoice ${invoiceId} to record a payment problem for the office; NOT recorded`, {
      ...context,
      line,
      error: readErr,
    });
    return;
  }
  if (!row) {
    console.error(`Invoice ${invoiceId} not found${companyId ? ` in company ${companyId}` : ""}; payment problem NOT recorded`, {
      ...context,
      line,
    });
    return;
  }
  const next = withNoteLine(row.internal_notes, line);
  if (next === null) {
    console.log(`Invoice ${invoiceId} already carries this payment problem in its internal notes — not repeating it`);
    return;
  }
  const { data: noted, error: noteErr } = await supabase
    .from("invoices")
    .update({ internal_notes: next })
    .eq("id", invoiceId)
    .eq("company_id", row.company_id)
    .select("id");
  if (noteErr) {
    console.error(`Could not record the payment problem on invoice ${invoiceId}`, { ...context, line, error: noteErr });
  } else if (!noted || noted.length === 0) {
    console.error(`The payment-problem note matched NO ROWS on invoice ${invoiceId} in company ${row.company_id}`, { ...context, line });
  } else {
    console.log(`Invoice ${invoiceId}: recorded "${line}" for the office`);
  }
}

/** Append one customer-visible line to a QUOTE's notes, once. See above. */
async function appendNoteToQuote(
  quoteId: string,
  companyId: string | null,
  line: string,
  context: Record<string, unknown>,
): Promise<void> {
  const readQuery = supabase
    .from("quotes")
    .select("id, company_id, notes")
    .eq("id", quoteId);
  if (companyId) readQuery.eq("company_id", companyId);
  const { data: row, error: readErr } = await readQuery.maybeSingle();
  if (readErr) {
    console.error(`Could not read quote ${quoteId} to record a payment status; the customer will see no trail of it`, { ...context, error: readErr });
    return;
  }
  if (!row) {
    console.error(`Quote ${quoteId} not found${companyId ? ` in company ${companyId}` : ""}; payment status NOT recorded`, context);
    return;
  }
  const next = withNoteLine(row.notes, line);
  if (next === null) {
    console.log(`Quote ${quoteId} already carries this payment note — not repeating it`);
    return;
  }
  const { data: noted, error: noteErr } = await supabase
    .from("quotes")
    .update({ notes: next })
    .eq("id", quoteId)
    .eq("company_id", row.company_id)
    .select("id");
  if (noteErr) {
    console.error(`Could not record the payment status on quote ${quoteId}`, { ...context, error: noteErr });
  } else if (!noted || noted.length === 0) {
    console.error(`The payment-status note matched NO ROWS on quote ${quoteId} in company ${row.company_id}`, context);
  } else {
    console.log(`Quote ${quoteId}: recorded "${line}"`);
  }
}

/**
 * "Save card for future use" was ticked on a Checkout that has now settled:
 * record the method Stripe kept, so it shows up on the next Collect Payment
 * screen and in the portal wallet. Collect Payment's batch Checkouts and
 * Collect Deposit's deposit Checkouts both come through here (QT-20).
 *
 * The tenant the row lands in is decided by retainPaymentMethodTenant: the
 * EVENT's tenant, never a metadata.company_id that contradicts it. The customer
 * is also re-read inside that tenant before anything is stored; a customer id
 * that is not ours is simply not ours.
 *
 * The intent and the payment method are read ON THE EVENT'S CONNECTED ACCOUNT.
 * getStripe() is the platform's client, and a Connect tenant's Checkout lives
 * on the tenant's account, so reading it with the platform key alone answered
 * "no such payment_intent" and no Connect tenant ever had a card saved.
 *
 * Never throws. Recording the card is a convenience; the payment itself has
 * already been credited by the time this runs, and must not be retried or
 * failed because of it.
 */
async function retainCheckoutPaymentMethod(opts: {
  session: Stripe.Checkout.Session;
  metadata: Record<string, string>;
  eventCompanyId: string | null;
  stripeAccount: string | null;
}): Promise<void> {
  const { session, metadata, eventCompanyId } = opts;
  const paymentIntentId = (session.payment_intent as string) || null;
  const pmTenant = retainPaymentMethodTenant(metadata, eventCompanyId, paymentIntentId);
  if (!pmTenant || !paymentIntentId) return;
  const requestOptions = opts.stripeAccount ? [{ stripeAccount: opts.stripeAccount }] : [];

  try {
    const { data: pmCustomer, error: pmCustomerErr } = await supabase
      .from("customers")
      .select("id")
      .eq("id", metadata.customer_id)
      .eq("company_id", pmTenant)
      .maybeSingle();
    if (pmCustomerErr) throw pmCustomerErr;
    if (!pmCustomer) {
      throw new Error(`customer ${metadata.customer_id} is not in tenant ${pmTenant}; payment method not saved`);
    }
    const pi = await getStripe().paymentIntents.retrieve(paymentIntentId, ...requestOptions);
    const pmId = typeof pi.payment_method === "string" ? pi.payment_method : pi.payment_method?.id;
    if (!pmId) return;
    const pm = await getStripe().paymentMethods.retrieve(pmId, ...requestOptions);
    const row = savedPaymentMethodRow({
      tenantId: pmTenant,
      customerId: metadata.customer_id,
      stripeCustomerId: typeof pi.customer === "string" ? pi.customer : pi.customer?.id,
      pm,
    });
    // Spelled out column by column so schema:audit can check every one it writes.
    const { error: pmErr } = await supabase.from("customer_payment_methods").insert({
      company_id: row.company_id,
      customer_id: row.customer_id,
      stripe_customer_id: row.stripe_customer_id,
      stripe_payment_method_id: row.stripe_payment_method_id,
      payment_type: row.payment_type,
      brand: row.brand,
      last4: row.last4,
      exp_month: row.exp_month,
      exp_year: row.exp_year,
      is_default: row.is_default,
      autopay_enabled: row.autopay_enabled,
    });
    if (pmErr) console.error("Error saving payment method:", pmErr);
  } catch (e) {
    console.error("Could not save payment method from checkout:", { sessionId: session.id, companyId: pmTenant, error: e });
  }
}

/**
 * A checkout session whose money has NOT settled — either still clearing, or
 * returned by the bank.
 *
 * NOTHING is credited here, in either case, and nothing is reversed for a
 * failure: an in-flight payment was never credited in the first place, so the
 * balance the customer is looking at was right all along. What this does is
 * leave the trail on the row the customer can actually see, per shape:
 *
 *   quote_deposit          → quotes.notes  (client-portal's get_quote returns
 *                            `select("*")`, and QuoteDetail renders notes on
 *                            screen and in the emailed/printed quote)
 *   invoice_payment        → invoices.notes on that invoice
 *   invoice_payment_batch  → invoices.notes on every invoice in the allocation
 *   lead_autopay           → logged only. There is no conversion to undo — the
 *                            gate above stops it — and the lead has no
 *                            customer-facing row of its own to annotate.
 */
async function recordUnsettledCheckout(opts: {
  session: Stripe.Checkout.Session;
  metadata: Record<string, string>;
  eventCompanyId: string | null;
  amountPaidCents: number;
  outcome: "in_flight" | "failed";
  eventType: string;
}): Promise<void> {
  const { session, metadata, eventCompanyId, amountPaidCents, outcome, eventType } = opts;
  const isAch = (session.payment_method_types || []).includes("us_bank_account");
  const line = outcome === "in_flight"
    ? inFlightPaymentNote(amountPaidCents, isAch)
    : failedPaymentNote(amountPaidCents, isAch);
  const context = {
    sessionId: session.id,
    paymentIntent: (session.payment_intent as string) || null,
    paymentStatus: session.payment_status ?? null,
    amountPaidCents,
  };
  console.log(
    `${eventType} ${session.id}: ${amountPaidCents} cents ${outcome === "in_flight" ? "AUTHORISED AND CLEARING" : "RETURNED BY THE BANK"} — nothing credited`,
    { type: metadata.type ?? null, isAch },
  );

  if (metadata.type === "quote_deposit" && metadata.quote_id) {
    // THE RECORD, not the note. quotes.notes is a customer-visible trail and it
    // stays, but it is prose: no guard parses it, so on its own it left an
    // authorised-and-clearing ACH deposit completely invisible to
    // collect-deposit, to client-portal and to the office screen.
    if (outcome === "in_flight") {
      await placeDepositHold({
        quoteId: metadata.quote_id,
        eventCompanyId,
        amountCents: amountPaidCents,
        stripeObjectId: session.id,
        stripeObjectKind: "checkout_session",
        source: "collect_deposit",
        context,
      });
    } else {
      // The bank returned it. Nothing was ever credited, so nothing is
      // reversed — the hold simply stops blocking, and the customer is left
      // no worse off than if they had never paid.
      await resolveDepositHold({
        quoteId: metadata.quote_id,
        eventCompanyId,
        stripeObjectId: session.id,
        resolution: "released",
        note: `${eventType}: returned by the bank`,
        context,
      });
    }
    await appendNoteToQuote(metadata.quote_id, eventCompanyId, line, context);
    return;
  }

  const invoiceIds = new Set<string>();
  if (metadata.type === "invoice_payment" && metadata.invoice_id) invoiceIds.add(metadata.invoice_id);
  if (metadata.type === "invoice_payment_batch") {
    for (const alloc of parseBatchAllocations(metadata)) invoiceIds.add(alloc.invoiceId);
    if (metadata.invoice_id) invoiceIds.add(metadata.invoice_id);
  }
  if (invoiceIds.size > 0) {
    for (const invoiceId of invoiceIds) {
      await appendNoteToInvoice(invoiceId, eventCompanyId, line, context);
    }
    return;
  }

  if (metadata.type === "lead_autopay" && metadata.lead_id) {
    console.log(
      `lead_autopay ${metadata.lead_id}: enrollment is ${outcome === "in_flight" ? "still clearing" : "returned unpaid"} — the lead is deliberately NOT converted yet`,
      context,
    );
    return;
  }

  console.error(
    `${eventType} ${session.id}: ${amountPaidCents} cents did not settle and this session carries no shape we can annotate (type=${metadata.type ?? "none"}); the customer sees no trail`,
    context,
  );
}

/**
 * ── A MONTHLY-BILLING ENROLLMENT, RECORDED WHEN ITS CHECKOUT COMPLETES ──
 *
 * manage-invoices' create_subscription_link and create_subscription start the
 * enrollment as a Checkout session in subscription mode, tagged
 * metadata.type = subscription_invite. The homeowner completes it, so nothing
 * in the app is there to record it: only save_subscription_result ever wrote
 * customer_subscriptions, for a signed-in office user landing on /payments,
 * and a homeowner never does (IP-06). The subscription billed monthly at
 * Stripe and never appeared in the CRM.
 *
 * Not gated on settled money: the subscription exists at Stripe whether or not
 * its first ACH debit has cleared, and the async_payment events rerun this and
 * refresh the status.
 *
 * The tenant is the connected account on the event, and metadata.company_id
 * must name it (enrollmentFromCheckout). The customer and the property are then
 * re-read inside that tenant, and a row is written only when both are there
 * and the property belongs to that customer. This is load-bearing:
 * customer_subscriptions.customer_id has a plain foreign key to customers(id),
 * not the composite tenant key invoices have, so another tenant's customer id
 * would be accepted, and list_subscriptions would show that customer's name
 * and email. A refusal is logged and answered 200, because a retry cannot make
 * the rows appear. A failed read or write throws, so the dedup claim is
 * released and Stripe redelivers.
 *
 * It saves no payment method and changes no billing preference: the homeowner
 * agreed to a monthly subscription, not to other invoices being charged to that
 * account. That stays an explicit action in the office.
 */
async function recordSubscriptionEnrollment(opts: {
  session: Stripe.Checkout.Session;
  metadata: Record<string, string>;
  eventCompanyId: string | null;
  account: string | null;
  eventId: string;
  eventType: string;
}): Promise<void> {
  const { session, metadata, eventCompanyId, account, eventId, eventType } = opts;
  const idOf = (v: unknown): string | null =>
    typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null;
  const context = { eventId, eventType, sessionId: session.id, account };

  const decision = enrollmentFromCheckout({
    metadata,
    eventCompanyId,
    mode: session.mode,
    subscriptionId: idOf(session.subscription),
    stripeCustomerId: idOf(session.customer),
  });
  if (decision.kind === "refuse") {
    console.error(`${eventType} ${eventId}: subscription enrollment NOT recorded: ${decision.reason}`, context);
    return;
  }
  const { companyId, customerId, locationId, subscriptionId, stripeCustomerId } = decision;

  const { data: customer, error: customerErr } = await supabase
    .from("customers")
    .select("id")
    .eq("id", customerId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (customerErr) {
    console.error(`${eventType} ${eventId}: enrollment customer lookup failed`, { ...context, error: customerErr });
    throw new Error(`Could not read customer ${customerId} for subscription ${subscriptionId}`);
  }
  const { data: location, error: locationErr } = await supabase
    .from("locations")
    .select("id, customer_id")
    .eq("id", locationId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (locationErr) {
    console.error(`${eventType} ${eventId}: enrollment property lookup failed`, { ...context, error: locationErr });
    throw new Error(`Could not read property ${locationId} for subscription ${subscriptionId}`);
  }
  if (!customer || !location || location.customer_id !== customerId) {
    console.error(
      `${eventType} ${eventId}: subscription ${subscriptionId} names customer ${customerId} and property ${locationId}, which are not one client of company ${companyId}; NOT recorded`,
      { ...context, customerFound: !!customer, locationFound: !!location },
    );
    return;
  }

  const subscription = await getStripe().subscriptions.retrieve(subscriptionId, { stripeAccount: account });
  const fallbackCents = Number(metadata.amount_cents);
  const fields = enrollmentFields(subscription, Number.isSafeInteger(fallbackCents) ? fallbackCents : 0);
  if (!toSubStatus(subscription.status)) {
    console.error(`${eventType} ${eventId}: unmapped Stripe subscription status; recording as past_due`, {
      ...context,
      subscriptionId,
      stripeStatus: subscription.status,
    });
  }

  // One row per subscription in the tenant. completed and the async events
  // for the same session all land here; the later ones refresh the row.
  const { data: existing, error: existingErr } = await supabase
    .from("customer_subscriptions")
    .select("id")
    .eq("company_id", companyId)
    .eq("stripe_subscription_id", subscriptionId)
    .limit(1);
  if (existingErr) {
    console.error(`${eventType} ${eventId}: enrollment dedup check failed`, { ...context, error: existingErr });
    throw new Error(`Could not check whether subscription ${subscriptionId} is already recorded`);
  }

  if (existing && existing.length > 0) {
    const { error: refreshErr } = await supabase
      .from("customer_subscriptions")
      .update({
        status: fields.status,
        amount: fields.amount,
        interval: fields.interval,
        stripe_price_id: fields.stripe_price_id,
        current_period_start: fields.current_period_start,
        current_period_end: fields.current_period_end,
      })
      .eq("id", existing[0].id)
      .eq("company_id", companyId);
    if (refreshErr) {
      console.error(`${eventType} ${eventId}: enrollment refresh failed`, { ...context, error: refreshErr });
      throw new Error(`Could not refresh subscription ${subscriptionId}`);
    }
    console.log(`${eventType} ${eventId}: subscription ${subscriptionId} refreshed (${fields.status})`, context);
    return;
  }

  const { error: insertErr } = await supabase.from("customer_subscriptions").insert({
    company_id: companyId,
    customer_id: customerId,
    property_id: locationId,
    stripe_subscription_id: subscriptionId,
    stripe_customer_id: stripeCustomerId,
    status: fields.status,
    amount: fields.amount,
    interval: fields.interval,
    stripe_price_id: fields.stripe_price_id,
    current_period_start: fields.current_period_start,
    current_period_end: fields.current_period_end,
  });
  if (insertErr) {
    console.error(`${eventType} ${eventId}: subscription billing at Stripe but NOT recorded`, { ...context, error: insertErr });
    throw new Error(`Could not record subscription ${subscriptionId}`);
  }
  console.log(`${eventType} ${eventId}: subscription ${subscriptionId} recorded for customer ${customerId} (${fields.status})`, context);
}

// Every payment email in this file goes out through the shared sender, which
// manage-invoices auto_charge and client-portal confirm_payment use too. For an
// invoice-bound intent the writer whose credit landed sends; see the header of
// _shared/payment-emails.ts.
const dispatchPaymentEmails = (opts: PaymentEmails) => sendPaymentEmails(supabase, "stripe-webhook", opts);

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  const signature = req.headers.get("stripe-signature");
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");

  if (!signature || !webhookSecret) {
    console.error("Missing stripe-signature header or STRIPE_WEBHOOK_SECRET");
    return new Response("Webhook secret not configured", { status: 400 });
  }

  const body = await req.text();

  let event: Stripe.Event;
  try {
    event = await getStripe().webhooks.constructEventAsync(body, signature, webhookSecret);
  } catch (err) {
    console.error("Webhook signature verification failed:", err.message);
    return new Response(`Webhook Error: ${err.message}`, { status: 400 });
  }

  console.log(`Processing event: ${event.type} (${event.id})`);

  // ── Which tenant is this event about? ──
  //
  // Under Connect, a customer payment happens on the pool company's OWN Stripe
  // account, and Stripe stamps `event.account` with it. That is the only
  // trustworthy tenant signal here: everything else in the payload is metadata
  // WE wrote at checkout time, so using it alone would mean a connected account
  // could act on another company's rows if that metadata were ever wrong.
  //
  // Kept nullable rather than required, because this endpoint still receives
  // platform-account events (legacy charges taken before Connect). Those are
  // handled exactly as before via metadata.
  let eventCompanyId: string | null = null;
  if (event.account) {
    const { data: acctCompany, error: acctCompanyError } = await supabase
      .from("companies")
      .select("id")
      .eq("stripe_connect_account_id", event.account)
      .maybeSingle();

    // "The lookup failed" is not "we do not know this account". Discarding the
    // error sent a real payment down the unknown_account branch below, which
    // answers 200 — and a 200 tells Stripe never to redeliver. One transient
    // database blip would have silently thrown away a customer's payment.
    // 500 here is safe: this runs BEFORE the dedup row is written, so the
    // redelivery re-runs the handler from the top.
    if (acctCompanyError) {
      console.error(`Event ${event.id}: connected-account lookup failed`, {
        account: event.account,
        error: acctCompanyError,
      });
      return new Response(
        JSON.stringify({ error: "tenant lookup unavailable" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }

    eventCompanyId = (acctCompany?.id as string) ?? null;

    if (!eventCompanyId) {
      // A signed event from an account we do not recognise. 200, not an error:
      // retrying will not make the account appear, and a non-2xx would have
      // Stripe redeliver it indefinitely.
      console.error(`Event ${event.id} came from unknown connected account ${event.account}`);
      return new Response(
        JSON.stringify({ received: true, ignored: "unknown_account" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    console.log(`Event ${event.id} belongs to company ${eventCompanyId} (${event.account})`);
  }

  // ── Idempotency: record the event first; a duplicate delivery short-circuits ──
  {
    // `payload` is stored because routing below is driven ENTIRELY by the
    // metadata Stripe hands us, and without the body a "returned 200 but wrote
    // nothing" event is undiagnosable after the fact: the no-metadata branch and
    // a genuinely broken deposit look identical from outside. This column has
    // existed since the table was created and was never populated — every event
    // recorded before this line went in has payload NULL and cannot be
    // explained retroactively.
    const { error: dedupError } = await supabase
      .from("stripe_webhook_events")
      .insert({
        event_id: event.id,
        event_type: event.type,
        company_id: eventCompanyId,
        payload: event as unknown as Record<string, unknown>,
      });
    if (dedupError) {
      if (dedupError.code === "23505") {
        console.log(`Duplicate event ${event.id} ignored`);
        return new Response(JSON.stringify({ received: true, duplicate: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      console.error("Failed to record webhook event:", dedupError);
      return new Response(JSON.stringify({ error: "dedup store unavailable" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  try {
    switch (event.type) {
      // ── Checkout: completed, and the two DELAYED outcomes that follow it ──
      //
      // All three land in one case on purpose. `checkout.session.completed` is
      // not a synonym for "paid": for a delayed-notification method it fires
      // IMMEDIATELY with payment_status "unpaid" and settlement arrives days
      // later as async_payment_succeeded — or never, as async_payment_failed.
      // Splitting the settle path into a second copy for the async event is how
      // the two would drift; checkoutOutcome() decides, and one body credits.
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
      case "checkout.session.async_payment_failed": {
        const session = event.data.object as Stripe.Checkout.Session;
        let metadata = session.metadata || {};
        // Sessions started from a Payment Link may not carry the link's metadata.
        if (!metadata.type && session.payment_link) {
          try {
            const link = await getStripe().paymentLinks.retrieve(session.payment_link as string);
            metadata = { ...(link.metadata || {}), ...metadata };
          } catch (e) {
            console.error("Could not load payment link metadata", e);
          }
        }

        // A monthly-billing enrollment is not a payment to settle. Its
        // subscription is recorded, or refreshed on the async events, and
        // nothing below applies to it.
        if (metadata.type === SUBSCRIPTION_INVITE_TYPE) {
          await recordSubscriptionEnrollment({
            session,
            metadata,
            eventCompanyId,
            account: event.account ?? null,
            eventId: event.id,
            eventType: event.type,
          });
          break;
        }

        // Everything below is in integer cents; divide only at the render boundary.
        // Credit only the base amount — any card surcharge is a processor fee, not invoice credit.
        const amountPaidCents =
          Number(metadata.base_amount_cents) || (session.amount_total || 0);

        // ── Has this money actually MOVED? ──
        //
        // Everything below this gate books settled money: a paid invoice, a
        // credited balance, a credited deposit ledger, an approved quote, a
        // converted lead. Until now none of it asked, because nothing in this
        // project read session.payment_status — so an ACH deposit taken on the
        // office's own "ACH bank payment" button (collect-deposit:226-230,
        // CollectDeposit.tsx:215) was booked as PAID the moment the customer
        // clicked through, days before the bank moved a cent, and no handler
        // existed to undo it when the debit was returned.
        //
        // Proven live on the volume tenant, quote #294: replaying these writes
        // for a payment_status="unpaid" session left a paid $100.00 invoice,
        // deposit_paid_cents=10000, and every deposit guard in the codebase
        // answering 409 deposit_already_paid on a deposit nobody had paid.
        const outcome = checkoutOutcome(event.type, session.payment_status);
        if (outcome !== "settle") {
          await recordUnsettledCheckout({
            session, metadata, eventCompanyId, amountPaidCents, outcome, eventType: event.type,
          });
          break;
        }

        if (metadata.type === "quote_deposit" && metadata.quote_id) {
          // Scoped to the tenant Stripe stamped on the event when there is one.
          // `company_id` is selected because the quote's OWN tenant — not a
          // company id read out of metadata we wrote at checkout time — is what
          // the ledger credit below filters on; see the note there.
          const quoteQuery = supabase
            .from("quotes")
            // deposit_mode/type/value are new: the capture re-validation below
            // needs what the quote REQUIRES, which nothing on this path used to
            // read. It credited metadata.expected_deposit_cents and
            // metadata.base_amount_cents, both decided when the checkout session
            // was created.
            .select("company_id, quote_number, customer_id, amount_total, deposit_paid_cents, deposit_mode, deposit_type, deposit_value")
            .eq("id", metadata.quote_id);
          if (eventCompanyId) quoteQuery.eq("company_id", eventCompanyId);
          const { data: quote, error: quoteError } = await quoteQuery.maybeSingle();
          // Feeds the receipt's wording, the customer fallback AND the deposit
          // ledger written further down. The ledger write is guarded on `quote`
          // being non-null for that reason — a deposit credited from a balance
          // we could not read is the amount_paid wipe in another costume.
          if (quoteError) console.error("Error loading quote for deposit:", quoteError);

          // Approval is decided AFTER the ledger credit below, by
          // approveQuoteForPaidDeposit, and never from metadata. It used to be
          // decided here from metadata.expected_deposit_cents against THIS
          // payment, only for a quote still `sent` (QT-09): opening the quote in
          // the portal made it `viewed`, and a deposit finished by a second,
          // partial checkout never covered the whole figure on its own. The
          // quote row's own tenant is still the only fence: a connected account
          // naming another tenant's quote in metadata finds no row above, and
          // nothing is approved or credited.
          if (!quote) {
            console.error(
              `quote_deposit: quote ${metadata.quote_id} not found in tenant ${eventCompanyId ?? "(none)"}; approval and ledger credit both skipped`,
            );
          }

          await dispatchPaymentEmails({
            companyId: eventCompanyId ?? metadata.company_id ?? null,
            amountPaidCents,
            paymentType: "quote_deposit",
            reference: quote?.quote_number ? `Quote #${quote.quote_number}` : null,
            customerId: quote?.customer_id ?? metadata.customer_id ?? null,
            customerEmailFallback: session.customer_details?.email ?? null,
          });

          // Record the deposit as a paid invoice linked to the quote so it shows
          // up in reconciliation (quote detail, job detail, invoice creation).
          // The quote's own tenant comes FIRST. `metadata.company_id` is a value
          // we wrote at checkout time, and it is the filter on the ledger credit
          // further down: if it names any tenant other than the quote's, that
          // UPDATE matches no rows — which Postgres reports as SUCCESS — and the
          // deposit is silently never credited. Reading the tenant off the row
          // being written removes the disagreement instead of detecting it.
          const depositCompanyId = quote?.company_id ?? eventCompanyId ?? metadata.company_id ?? null;
          const paymentIntentId = (session.payment_intent as string) || null;
          // One description for the invoice and its line item, and it carries
          // BOTH keys the already-paid guards search on: `#<quote_number>`
          // (collect-deposit, CollectDeposit) and the id prefix
          // (client-portal's `%Deposit for Quote%<IDPREFIX>%` ILIKE). A deposit
          // banked here is then visible to every route that asks "has this
          // already been paid?" rather than only to the one that wrote it.
          const depositIdPrefix = String(metadata.quote_id).slice(0, 8).toUpperCase();
          const depositDescription = quote?.quote_number
            ? `Deposit for Quote #${quote.quote_number} (${depositIdPrefix})`
            : `Deposit for Quote ${depositIdPrefix}`;

          // ── RE-VALIDATE THIS CAPTURE AGAINST WHAT IS STILL OUTSTANDING ──
          //
          // Same window as the PaymentIntent path: everything above this line
          // trusts figures decided when the CHECKOUT SESSION was created
          // (metadata.expected_deposit_cents, metadata.base_amount_cents), and a
          // session URL stays payable. `remaining_deposit_cents` was stamped
          // into metadata for exactly this reconstruction and never read back.
          let depositNote = "Stripe deposit payment";
          let checkoutAlreadyPaidCents: number | null = null;
          if (quote && depositCompanyId && paymentIntentId) {
            // With no deposit configured the office collects the whole quote,
            // which is what collect-deposit's own requiredCents does.
            const coRequiredCents = requiredDepositCents(quote) ?? (Number(quote.amount_total) || 0);
            const coOutstanding = await outstandingBeforeCapture({
              companyId: depositCompanyId,
              customerId: quote.customer_id ?? metadata.customer_id ?? null,
              quoteId: metadata.quote_id,
              quoteNumber: quote.quote_number,
              requiredCents: coRequiredCents,
              ledgerPaidCents: quote.deposit_paid_cents,
              excludeStripePaymentIntentId: paymentIntentId,
            });
            if (!coOutstanding) {
              console.error(
                `${event.type}: could not re-validate this ${amountPaidCents}-cent deposit capture against what quote ${metadata.quote_id} still owed; it was recorded WITHOUT that check`,
                { sessionId: session.id, paymentIntentId },
              );
            } else if (coOutstanding.alreadyRecorded) {
              // Already banked by an earlier delivery, or by the PaymentIntent
              // path. Re-judging would count this payment against itself.
              console.log(
                `${event.type}: payment intent ${paymentIntentId} is already in the books; capture re-validation skipped`,
              );
            } else {
              checkoutAlreadyPaidCents = coOutstanding.alreadyPaidCents;
              const verdict = judgeDepositCapture({
                requiredCents: coRequiredCents,
                alreadyPaidCents: coOutstanding.alreadyPaidCents,
                heldCents: coOutstanding.heldCents,
                capturedCents: amountPaidCents,
              });
              if (verdict.overCaptured) {
                depositNote = `${depositNote}\n${overCaptureNote(verdict, amountPaidCents)}`;
                console.error(
                  `DEPOSIT OVER-COLLECTED — ${amountPaidCents} cents settled on quote ${metadata.quote_id} but only ${verdict.outstandingCents} cents were still outstanding; ${verdict.excessCents} cents were taken for money this quote no longer owed`,
                  {
                    sessionId: session.id,
                    paymentIntentId,
                    companyId: depositCompanyId,
                    requiredCents: coRequiredCents,
                    alreadyPaidCents: coOutstanding.alreadyPaidCents,
                    heldCents: coOutstanding.heldCents,
                    outstandingCents: verdict.outstandingCents,
                    excessCents: verdict.excessCents,
                  },
                );
              }
            }
          }
          // SCOPED BY TENANT. This was the one read in this service-role handler
          // that was not — every sibling query carries company_id and this one
          // filtered on stripe_invoice_id alone. Stripe ids are globally unique
          // so it could not in fact return another tenant's row today, but the
          // failure mode if it ever did is the worst shape available here:
          // `alreadyRecorded` comes back truthy, the insert AND the ledger
          // credit are both skipped, and a real deposit is silently dropped on
          // the strength of a row belonging to somebody else. An unscoped read
          // in a handler where RLS is off is a defect whether or not today's
          // key space happens to save it.
          const { data: alreadyRecorded, error: alreadyRecordedError } = paymentIntentId && depositCompanyId
            ? await supabase
                .from("invoices")
                .select("id")
                .eq("company_id", depositCompanyId)
                .eq("stripe_invoice_id", paymentIntentId)
                .maybeSingle()
            : { data: null, error: null };

          // This read is the only thing preventing a second paid invoice for a
          // deposit already banked. A discarded error reads as "not recorded
          // yet" and inserts the duplicate. Skipping the insert instead leaves
          // one deposit missing from reconciliation, which a human can add;
          // a phantom paid invoice quietly overstates revenue.
          if (alreadyRecordedError) {
            console.error("Deposit dedup check failed; NOT recording deposit invoice", {
              quoteId: metadata.quote_id,
              paymentIntentId,
              error: alreadyRecordedError,
            });
          } else if (!depositCompanyId) {
            // invoices.company_id is NOT NULL and defaults to auth_company_id(),
            // which is null under the service role — so there is no such thing
            // as inserting this row "without" a tenant. Refuse rather than
            // raise a not-null violation nobody reads.
            console.error(
              `quote_deposit: no company for quote ${metadata.quote_id}; ${amountPaidCents} cents collected but NOT recorded`,
              { sessionId: session.id },
            );
          } else if (!alreadyRecorded) {
            // `invoices` has no quote_id column — proven live against this
            // project: 42703 "column quote_id of relation invoices does not
            // exist" — so THIS INSERT HAS NEVER SUCCEEDED. Every deposit taken
            // through Stripe checkout was charged and then never recorded, and
            // because nothing here reads the result the webhook still answered
            // 200. The quote row is the deposit ledger instead
            // (quotes.deposit_paid_cents), which is what QuoteDetail,
            // JobDetail and InvoiceCreate already read; it is credited below.
            const { data: depositInvoice, error: depErr } = await supabase
              .from("invoices")
              .insert({
                company_id: depositCompanyId,
                customer_id: quote?.customer_id ?? metadata.customer_id ?? null,
                amount_due: amountPaidCents,
                amount_paid: amountPaidCents,
                status: "paid",
                paid_at: new Date().toISOString(),
                issued_at: new Date().toISOString(),
                stripe_invoice_id: paymentIntentId,
                // The real dedup guard. invoices_stripe_pi_uk is UNIQUE on
                // (company_id, stripe_payment_intent_id) where not null, so a
                // redelivered webhook cannot produce a second paid deposit
                // invoice even if it races the `alreadyRecorded` read above.
                // A constraint the database enforces is worth more than a
                // read whose failure mode is "insert the duplicate".
                stripe_payment_intent_id: paymentIntentId,
                description: depositDescription,
                notes: depositNote,
              })
              .select("id")
              .maybeSingle();

            if (depErr && depErr.code === "23505") {
              // Already recorded by an earlier delivery of this event. Not an
              // error, and it must not reach the ledger credit below.
              console.log(`Deposit for payment intent ${paymentIntentId} already recorded — skipping`);
            } else if (depErr) {
              console.error(
                `Error recording deposit invoice; ${amountPaidCents} cents collected for quote ${metadata.quote_id} is NOT in the books`,
                depErr,
              );
            } else if (depositInvoice) {
              // company_id is EXPLICIT. invoice_line_items.company_id is NOT NULL
              // DEFAULT auth_company_id(), which is null under the service role,
              // so this insert raised
              //   22004 company_id is required: no tenant session present and
              //         none supplied (table invoice_line_items)
              // from the set_company_id() trigger on every single delivery —
              // proven live against this project. Nothing but `console.error`
              // looked, so the webhook still answered 200 and every
              // Stripe-checkout deposit invoice has rendered a $0.00 subtotal
              // against its real total ever since (InvoiceDetail sums
              // line_items.amount). This is the same omission that was fixed one
              // level up on the invoice insert and missed one level down.
              const { error: liErr } = await supabase.from("invoice_line_items").insert({
                company_id: depositCompanyId,
                invoice_id: depositInvoice.id,
                description: depositDescription,
                quantity: 1,
                unit_amount: amountPaidCents,
                amount: amountPaidCents,
              });
              if (liErr) console.error("Error recording deposit line item:", liErr);

              // ── AND THE CASH LEDGER. ──
              //
              // The SAME hole as the PaymentIntent deposit branch, on the
              // office's Stripe Checkout road: an invoice and a ledger credit
              // and no payments row, so a refund against an office-collected
              // deposit has nothing to decrement either. Only reached on a
              // FRESH invoice insert (a redelivery took the 23505 or the
              // `alreadyRecorded` branch above), and guarded again by
              // recordDepositPaymentRow's own read.
              //
              // chargeId is null here on purpose: a Checkout session does not
              // carry the charge, and retrieving it would be an extra Stripe
              // call in a handler that must answer fast. It costs nothing that
              // matters — payments_stripe_charge_uk exists for the case of TWO
              // writers, and this road has only one: a PaymentIntent created by
              // Checkout carries none of our metadata, so
              // payment_intent.succeeded is explicitly a no-op for it.
              if (depositCompanyId && paymentIntentId) {
                await recordDepositPaymentRow({
                  companyId: depositCompanyId,
                  customerId: quote?.customer_id ?? metadata.customer_id ?? null,
                  invoiceId: depositInvoice.id,
                  intentId: paymentIntentId,
                  chargeId: null,
                  amountCents: session.amount_total || amountPaidCents,
                  baseCents: amountPaidCents,
                  feeCents: Number(metadata.surcharge_cents) || 0,
                  isAch: (session.payment_method_types || []).includes("us_bank_account"),
                });
              } else {
                console.error(
                  `Deposit invoice ${depositInvoice.id} recorded but NOT written to the cash ledger: no ${depositCompanyId ? "payment intent id" : "company_id"} on this session; a refund against it will find no payments row`,
                  { sessionId: session.id },
                );
              }

              // Credit the deposit ledger. The deposit invoice above carries no
              // job_id and no quote_id, so nothing downstream can find it from
              // the quote — InvoiceCreate falls back to quotes.deposit_paid_cents
              // precisely because "invoices carry no quote_id". Without this
              // write the customer is invoiced the FULL job total after already
              // paying a deposit, which is the same double-charge as M5 arriving
              // by a different road.
              //
              // Read-modify-write, deliberately, and only when the read is
              // confirmed: there is no increment RPC in this schema, and
              // deriving a new balance from a read that failed is the exact
              // defect this file is being repaired for. The dedup on
              // stripe_invoice_id above is what keeps this to once per payment
              // intent; a redelivered event finds `alreadyRecorded` and never
              // reaches here.
              if (!quote) {
                console.error(
                  `Deposit invoice recorded but quote ${metadata.quote_id} could not be read; deposit ledger NOT credited — the next invoice for this job will not deduct the ${amountPaidCents} cents already paid`,
                  { error: quoteError },
                );
              } else {
                // `if (ledgerErr)` was blind to the failure it existed to catch.
                // An UPDATE that matches NO rows is a SUCCESS in Postgres:
                // rows_updated = 0, error null. Proven live on this tenant — the
                // same UPDATE with a company_id that is not the quote's own
                // returned 0 rows, changed deposit_paid_cents by nothing, and
                // raised nothing, so the webhook answered 200 with the ledger
                // uncredited and the customer set up to be charged the deposit
                // twice. `.select()` asks PostgREST for the updated rows back,
                // so the count is a fact rather than an inference.
                //
                // Credited from the RECONCILED prior balance when the capture
                // re-validation produced one. Adding to the raw column would
                // build on a ledger a refund may have left stale-high, since
                // nothing decremented it until charge.refunded learned how.
                const { data: ledgerRows, error: ledgerErr } = await supabase
                  .from("quotes")
                  .update({
                    deposit_paid_cents:
                      (checkoutAlreadyPaidCents ?? Number(quote.deposit_paid_cents || 0)) + amountPaidCents,
                  })
                  .eq("id", metadata.quote_id)
                  .eq("company_id", depositCompanyId)
                  .select("id, deposit_paid_cents");
                if (ledgerErr) {
                  console.error(
                    `Deposit invoice recorded but quotes.deposit_paid_cents NOT credited for quote ${metadata.quote_id}; the next invoice will not deduct the ${amountPaidCents} cents already paid`,
                    ledgerErr,
                  );
                } else if (!ledgerRows || ledgerRows.length === 0) {
                  console.error(
                    `Deposit invoice recorded but the ledger UPDATE matched NO ROWS for quote ${metadata.quote_id} in company ${depositCompanyId}; ${amountPaidCents} cents are paid and NOT credited — the next invoice will bill the full job total`,
                    { sessionId: session.id, paymentIntentId },
                  );
                } else {
                  console.log(
                    `Quote ${metadata.quote_id} deposit ledger credited ${amountPaidCents} cents (now ${ledgerRows[0].deposit_paid_cents})`,
                  );
                }
              }
            }
          }

          // A paid deposit is the customer's yes (QT-09). Asked of the quote's
          // ledger now that this payment is credited, on the fresh,
          // already-recorded and 23505 paths alike: the writer that banked it
          // first may have been one that never approved.
          if (quote) {
            await approveQuoteForPaidDeposit(supabase, "stripe-webhook", {
              quoteId: metadata.quote_id,
              companyId: quote.company_id,
            });
          }

          // The money landed, so the hold stops counting. LAST, deliberately —
          // after the deposit invoice and after the ledger credit.
          //
          // Every guard computes remaining = required - paid - held. Releasing
          // the hold BEFORE crediting the ledger would open a window in which
          // neither term covers this deposit and a second one could be taken;
          // releasing it AFTER means a crash in between leaves the deposit
          // counted twice, which merely REFUSES a further collection until the
          // hold expires. Over-blocking is recoverable, double-collecting is
          // not, so the ordering is chosen to fail that way.
          //
          // Runs on every settle, including the `alreadyRecorded` path: a
          // redelivery means somebody already banked this money, and the hold
          // must come off then too.
          await resolveDepositHold({
            quoteId: metadata.quote_id,
            eventCompanyId,
            stripeObjectId: session.id,
            resolution: "settled",
            note: `${event.type}: settled and recorded`,
            context: { sessionId: session.id, paymentIntentId },
          });

          // "Save card for future use" on Collect Deposit (QT-20). After the
          // credit and the hold, so keeping the card can never delay either.
          // Only a card is kept, and a card Checkout settles once, on
          // checkout.session.completed; a redelivery is dropped at the top.
          await retainCheckoutPaymentMethod({ session, metadata, eventCompanyId, stripeAccount: event.account ?? null });
        }

        if (metadata.type === "invoice_payment" && metadata.invoice_id) {
          // company_id is selected so the UPDATE below can be fenced to the
          // invoice's OWN tenant and its affected row count can mean something.
          const existingQuery = supabase
            .from("invoices")
            .select("company_id, invoice_number, customer_id, amount_due, amount_paid, stripe_invoice_id")
            .eq("id", metadata.invoice_id);
          if (eventCompanyId) existingQuery.eq("company_id", eventCompanyId);
          const { data: existing, error: existingError } = await existingQuery.maybeSingle();

          // The update below OVERWRITES amount_paid with a figure built from
          // this row, so a read that failed does two kinds of damage at once:
          // `existing?.amount_paid || 0` erases every payment already credited
          // to the invoice, and `existing?.amount_due || 0` makes the
          // `newPaidCents >= dueCents` test trivially true, stamping a
          // part-paid invoice "paid". Leaving the row untouched and shouting is
          // strictly better — the payment is still in Stripe and can be
          // reconciled, whereas a wiped balance cannot be recovered from here.
          const sessionPaymentIntentId = (session.payment_intent as string) || null;
          if (existingError || !existing) {
            console.error(
              "Refusing to credit invoice payment: could not read the invoice's current balance",
              { invoiceId: metadata.invoice_id, amountPaidCents, error: existingError ?? "invoice not found" },
            );
          } else if (sessionPaymentIntentId && existing.stripe_invoice_id === sessionPaymentIntentId) {
            // Already credited for THIS payment intent. Two different events can
            // now reach this body for one session — completed (paid) and
            // async_payment_succeeded — and `amount_paid + amountPaidCents` is
            // blind arithmetic that would happily run twice. The column this
            // path stamps is stripe_invoice_id, so that is the one to compare.
            console.log(`Invoice ${metadata.invoice_id} already credited for ${sessionPaymentIntentId} — not crediting it twice`);
          } else {
            const newPaidCents = (existing.amount_paid || 0) + amountPaidCents;
            const dueCents = existing.amount_due || 0;

            // Row count CHECKED. A Postgres UPDATE that matches nothing is a
            // success — `error` is null and not a cent moved — so the old
            // `if (error)` could not tell a credited invoice from an untouched
            // one, and the "credited N cents" line was printed either way. That
            // matters most exactly here: an uncredited invoice keeps showing its
            // full balance and the customer pays it twice.
            const { data: credited, error } = await supabase
              .from("invoices")
              .update({
                status: newPaidCents >= dueCents ? "paid" : "partial",
                amount_paid: newPaidCents,
                paid_at: new Date().toISOString(),
                stripe_invoice_id: session.payment_intent as string || null,
              })
              .eq("id", metadata.invoice_id)
              .eq("company_id", existing.company_id)
              .select("id");

            if (error) console.error("Error updating invoice:", error);
            else if (!credited || credited.length === 0) {
              console.error(
                `PAID BUT NOT CREDITED — the credit UPDATE matched NO ROWS for invoice ${metadata.invoice_id} in company ${existing.company_id}; ${amountPaidCents} cents were collected and the balance is unchanged`,
                { sessionId: session.id },
              );
            } else console.log(`Invoice ${metadata.invoice_id} credited ${amountPaidCents} cents (total ${newPaidCents})`);

            await dispatchPaymentEmails({
              companyId: eventCompanyId ?? metadata.company_id ?? null,
              amountPaidCents,
              paymentType: "invoice_payment",
              reference: existing.invoice_number ? `Invoice #${existing.invoice_number}` : null,
              customerId: existing.customer_id ?? metadata.customer_id ?? null,
              customerEmailFallback: session.customer_details?.email ?? null,
            });
          }
        }

        // A payment collected on the Collect Payment screen, split across one or
        // more invoices. The allocation list is chunked across alloc_0…alloc_n
        // because a single Stripe metadata value caps at 500 characters.
        if (metadata.type === "invoice_payment_batch") {
          const allocations = parseBatchAllocations(metadata);

          if (allocations.length === 0) {
            console.error(`invoice_payment_batch ${session.id} carried no usable allocations`);
          }

          const surchargeCents = Number(metadata.surcharge_cents) || 0;
          const surchargeInvoiceId = metadata.surcharge_invoice_id || "";

          for (const [index, alloc] of allocations.entries()) {
            // FENCED TO THE EVENT'S TENANT, like the single-invoice path above
            // (existingQuery) and unlike this read used to be. Without the
            // fence this credited whichever invoice the session METADATA named:
            // a connected-account owner pays $1 on their own account with
            // alloc_0 = "<another tenant's invoice id>:500000", Stripe delivers
            // the event stamped with THEIR account, the read here found the
            // victim's invoice by id alone, and the UPDATE below -- fenced to
            // inv.company_id, i.e. the VICTIM's tenant -- marked it paid. A
            // service-role client sees every tenant, so the only fence that
            // exists is the one written here.
            const allocQuery = supabase
              .from("invoices")
              .select("id, company_id, invoice_number, customer_id, amount_due, amount_paid, stripe_payment_intent_id")
              .eq("id", alloc.invoiceId);
            if (eventCompanyId) allocQuery.eq("company_id", eventCompanyId);
            const { data: inv, error: invError } = await allocQuery.maybeSingle();
            // Skipping the allocation is right either way — crediting an
            // invoice whose current balance we could not read would repeat the
            // amount_paid wipe fixed above. But "not found" and "the read
            // failed" need different follow-up from whoever reconciles this,
            // and money was taken for this allocation in both cases, so the
            // log has to say which happened and how much is unaccounted for.
            if (invError) {
              console.error(
                `invoice_payment_batch: lookup failed for invoice ${alloc.invoiceId}; ${alloc.cents} cents collected but NOT credited`,
                { sessionId: session.id, error: invError },
              );
              continue;
            }
            if (!inv) {
              console.error(
                `invoice_payment_batch: invoice ${alloc.invoiceId} not found; ${alloc.cents} cents collected but NOT credited`,
                { sessionId: session.id },
              );
              continue;
            }

            // Already credited for THIS payment intent — the completed(paid)
            // delivery and an async_payment_succeeded for the same session both
            // reach this body, and the arithmetic below is blind.
            const batchPaymentIntentId = (session.payment_intent as string) || null;
            if (batchPaymentIntentId && inv.stripe_payment_intent_id === batchPaymentIntentId) {
              console.log(`invoice_payment_batch: invoice ${inv.id} already credited for ${batchPaymentIntentId} — skipping`);
              continue;
            }

            // The card surcharge rides on one nominated invoice: it raises that
            // invoice's total as well as its paid amount, so the invoice does
            // not end up reading as over-paid by the fee.
            const fee = inv.id === surchargeInvoiceId ? surchargeCents : 0;
            if (fee > 0) {
              const { error: feeErr } = await supabase.from("invoice_line_items").insert({
                company_id: inv.company_id,
                invoice_id: inv.id,
                description: metadata.surcharge_label || "Credit Card Processing Fee",
                quantity: 1,
                unit_amount: fee,
                amount: fee,
              });
              if (feeErr) console.error("Error recording surcharge line item:", feeErr);
            }

            const newDue = (inv.amount_due || 0) + fee;
            const newPaid = (inv.amount_paid || 0) + alloc.cents + fee;
            const fullyPaid = newPaid >= newDue;

            // Row count CHECKED — see the note on the single-invoice credit
            // above. Fenced to the invoice's own tenant as well, so the count
            // answers "did THIS company's invoice move" rather than "did the
            // statement parse".
            // COMPARE AND SET on the intent column, the same rule the
            // PaymentIntent path uses: newPaid was computed from the row read
            // above, so the write may land only while that row still holds the
            // stripe_payment_intent_id the read saw. `neq` on a NULL column
            // matches nothing in SQL, so the null case needs its own filter.
            const batchCredit = supabase
              .from("invoices")
              .update({
                amount_due: newDue,
                amount_paid: newPaid,
                status: fullyPaid ? "paid" : "partial",
                paid_at: fullyPaid ? new Date().toISOString() : null,
                stripe_payment_intent_id: batchPaymentIntentId,
              })
              .eq("id", inv.id)
              .eq("company_id", inv.company_id);
            if (inv.stripe_payment_intent_id) {
              batchCredit.eq("stripe_payment_intent_id", inv.stripe_payment_intent_id);
            } else {
              batchCredit.is("stripe_payment_intent_id", null);
            }
            const { data: batchCredited, error: upErr } = await batchCredit.select("id");
            // A payments row is the cash ledger's claim that this invoice's
            // balance moved. It used to be written UNCONDITIONALLY below, so
            // when this credit failed -- and on a two-invoice batch it did, every
            // time, with 23505 from the old unique index on
            // (company_id, stripe_payment_intent_id) -- the ledger said invoice B
            // was paid while B's balance had not moved by a cent. Now the row is
            // written only when the credit landed on exactly the row it named.
            // The money IS collected either way; the error log is what
            // reconciliation works from, and a missing payments row is honest
            // where a phantom one is not.
            if (upErr) {
              console.error("Error crediting invoice:", upErr);
              continue;
            }
            if (!batchCredited || batchCredited.length === 0) {
              console.error(
                `invoice_payment_batch: the credit UPDATE matched NO ROWS for invoice ${inv.id} in company ${inv.company_id}; ${alloc.cents + fee} cents collected and NOT credited`,
                { sessionId: session.id },
              );
              continue;
            }

            const { error: payErr } = await supabase.from("payments").insert({
              company_id: inv.company_id,
              invoice_id: inv.id,
              customer_id: inv.customer_id,
              amount_cents: alloc.cents + fee,
              net_cents: alloc.cents,
              fee_cents: fee,
              method: session.payment_method_types?.includes("us_bank_account") ? "ach" : "card",
              status: "succeeded",
              notes: "Collected via Stripe Checkout",
              stripe_payment_intent_id: (session.payment_intent as string) || null,
              // payments has a UNIQUE (company_id, stripe_event_id) index, so one
              // event can stamp only one row. Replay safety for the rest of the
              // batch comes from the processed-events guard at the top of this
              // handler, which drops duplicate deliveries before we get here.
              stripe_event_id: index === 0 ? event.id : null,
            });
            if (payErr) console.error("Error recording payment row:", payErr);
          }

          // "Save card for future use" was ticked on Collect Payment. The
          // routine reads the intent on the connected account the Checkout
          // ran on; see its header (QT-20).
          await retainCheckoutPaymentMethod({ session, metadata, eventCompanyId, stripeAccount: event.account ?? null });

          const { data: firstInvoice, error: firstInvoiceError } = await supabase
            .from("invoices")
            .select("invoice_number, customer_id")
            .eq("id", metadata.invoice_id || allocations[0]?.invoiceId || "")
            .maybeSingle();
          // Receipt wording only — the crediting above already happened.
          if (firstInvoiceError) console.error("Error loading invoice for receipt:", firstInvoiceError);

          await dispatchPaymentEmails({
            companyId: eventCompanyId ?? metadata.company_id ?? null,
            amountPaidCents,
            paymentType: "invoice_payment",
            reference: allocations.length > 1
              ? `${allocations.length} invoices`
              : firstInvoice?.invoice_number
              ? `Invoice #${firstInvoice.invoice_number}`
              : null,
            customerId: firstInvoice?.customer_id ?? metadata.customer_id ?? null,
            customerEmailFallback: session.customer_details?.email ?? null,
          });
        }

        // Lead autopay enrollment completed — convert lead to active client
        if (metadata.type === "lead_autopay" && metadata.lead_id) {
          const leadCompanyId = eventCompanyId ?? metadata.company_id ?? null;
          const leadUpdate = supabase
            .from("customers")
            .update({
              status: "active",
              lead_pipeline_status: "closed",
              autopay_enabled: true,
            } as any)
            .eq("id", metadata.lead_id);
          // Fenced to the event's own tenant when Stripe told us one: this
          // writes a row addressed only by an id that came out of metadata.
          if (leadCompanyId) leadUpdate.eq("company_id", leadCompanyId);
          const { data: converted, error } = await leadUpdate.select("id");
          if (error) console.error("Error converting lead via autopay:", error);
          else if (!converted || converted.length === 0) {
            console.error(
              `Lead ${metadata.lead_id} NOT converted: the UPDATE matched no rows${leadCompanyId ? ` in company ${leadCompanyId}` : ""} — autopay was enrolled and the lead is still a lead`,
              { sessionId: session.id },
            );
          } else console.log(`Lead ${metadata.lead_id} converted to active client via autopay`);
        }

        break;
      }

      // ── A PaymentIntent settling: the ACH path, and Elements card payments ──
      //
      // The client portal confirms with Stripe ELEMENTS, not Checkout, and
      // ClientPortal.tsx defaults payMethod to "us_bank_account" — so ACH is the
      // COMMON path here, not an edge case. A us_bank_account PaymentIntent does
      // not settle when the customer confirms it: it answers "processing" and
      // succeeds days later when the bank clears. client-portal's
      // confirm_payment and confirm_deposit_payment both return early on
      // anything that is not "succeeded" and record NOTHING, and nothing in this
      // codebase listened for the event that finishes the job — there was no
      // payment_intent.succeeded handler anywhere in supabase/functions. Every
      // ACH payment was therefore debited from the customer's bank and then
      // lost, in both shapes:
      //   DEPOSIT  — deposit_paid_cents stayed 0 and no deposit invoice existed,
      //              so collect-deposit computed paid = 0 and the office charged
      //              the deposit a SECOND time.
      //   INVOICE  — amount_paid never advanced, the portal kept showing the
      //              full balance, and create_payment_intent recomputed
      //              amount_due - amount_paid off the stale row and charged the
      //              whole amount again.
      //
      // Routing comes from the metadata client-portal attaches at creation time
      // (create_payment_intent sets invoice_id; create_deposit_payment_intent
      // sets type=quote_deposit + quote_id), and EVERY write below is gated by
      // something the database enforces rather than by a read — this event is
      // redelivered by Stripe, and for an instantly-settling card the same money
      // is also written by the portal's own confirm action.
      case "payment_intent.processing":
      case "payment_intent.succeeded": {
        const intent = event.data.object as Stripe.PaymentIntent;
        const md = (intent.metadata || {}) as Record<string, string>;
        const settled = event.type === "payment_intent.succeeded";
        // Integer cents end to end. Credit the BASE amount only — the card
        // surcharge is a processor fee, not invoice credit, the same rule the
        // checkout path and both portal confirm actions already follow.
        const baseCents =
          Number(md.base_amount_cents) ||
          (settled ? intent.amount_received || 0 : intent.amount || 0);
        const isAch = (intent.payment_method_types || []).includes("us_bank_account");
        const chargeId =
          typeof intent.latest_charge === "string"
            ? intent.latest_charge
            : ((intent.latest_charge as Stripe.Charge | null)?.id ?? null);

        if (md.type === "quote_deposit" && md.quote_id) {
          if (!settled) {
            // Nothing is CREDITED until the bank clears it — inventing a paid
            // deposit invoice now would let collect-deposit refuse a deposit
            // that may still fail — but the debit is real and it is recorded.
            //
            // This branch used to be a console.log and nothing else. That is
            // the portal half of the double-collection: the customer's bank had
            // been debited, quotes.deposit_paid_cents was still 0, no deposit
            // invoice existed, and every guard therefore offered the whole
            // deposit again for the days it took to clear.
            await placeDepositHold({
              quoteId: md.quote_id,
              eventCompanyId,
              amountCents: baseCents,
              stripeObjectId: intent.id,
              stripeObjectKind: "payment_intent",
              source: "client_portal",
              context: { paymentIntent: intent.id, isAch },
            });
            console.log(
              `Deposit for quote ${md.quote_id} is in flight (${intent.id}, ${baseCents} cents${isAch ? ", ACH" : ""}) — held, nothing credited until it settles`,
            );
            break;
          }

          const quoteQuery = supabase
            .from("quotes")
            // The deposit configuration is new on this select. Nothing here used
            // to ask what the quote actually REQUIRED — it credited
            // metadata.base_amount_cents, decided when the intent was minted —
            // so it could not tell a first capture from a second one.
            .select("id, company_id, quote_number, customer_id, deposit_paid_cents, amount_total, deposit_mode, deposit_type, deposit_value")
            .eq("id", md.quote_id);
          if (eventCompanyId) quoteQuery.eq("company_id", eventCompanyId);
          const { data: quote, error: quoteErr } = await quoteQuery.maybeSingle();
          // Nothing has been written yet, so throwing is the SAFE answer here:
          // the catch at the bottom releases this event's dedup claim and
          // Stripe's redelivery runs the handler again from the top. Swallowing
          // it would answer 200 and lose a settled deposit for good.
          if (quoteErr) {
            throw new Error(
              `payment_intent.succeeded: quote ${md.quote_id} lookup failed; ${baseCents} cents have settled and are NOT recorded (${quoteErr.message})`,
            );
          }
          if (!quote) {
            console.error(
              `payment_intent.succeeded: quote ${md.quote_id} not found${eventCompanyId ? ` in company ${eventCompanyId}` : ""}; ${baseCents} cents settled and NOT recorded`,
              { paymentIntent: intent.id },
            );
            break;
          }

          const idPrefix = String(md.quote_id).slice(0, 8).toUpperCase();
          // Carries BOTH keys the already-paid guards search on: `#<number>`
          // (collect-deposit / CollectDeposit) and the id prefix
          // (client-portal's `%Deposit for Quote%<IDPREFIX>%` ILIKE), so a
          // deposit banked here is visible to every route that asks whether the
          // deposit has already been paid — not only to the one that wrote it.
          const description = quote.quote_number
            ? `Deposit for Quote #${quote.quote_number} (${idPrefix})`
            : `Deposit for Quote ${idPrefix}`;

          // ── RE-VALIDATE THIS CAPTURE AGAINST WHAT IS STILL OUTSTANDING ──
          //
          // The guard that sized this PaymentIntent ran at AUTHORISATION time
          // and its client_secret has been live ever since. invoices_stripe_pi_uk
          // is unique per INTENT, not per quote, so two intents for one quote
          // both settle — the homeowner only has to open the deposit page twice.
          // Nothing here asked the question again; `baseCents` was credited
          // blind.
          //
          // The excess is CREDITED, not refused and not refunded from here — see
          // judgeDepositCapture's header for why — and it is written onto the
          // invoice as well as into the log, so the office has a copy.
          const piRequiredCents = requiredDepositCents(quote) ?? 0;
          const piOutstanding = await outstandingBeforeCapture({
            companyId: quote.company_id,
            customerId: quote.customer_id ?? (md.customer_id || null),
            quoteId: quote.id,
            quoteNumber: quote.quote_number,
            requiredCents: piRequiredCents,
            ledgerPaidCents: quote.deposit_paid_cents,
            excludeStripePaymentIntentId: intent.id,
          });
          let piCaptureNote: string | null = isAch
            ? "Stripe deposit payment (bank transfer)"
            : "Stripe deposit payment";
          if (!piOutstanding) {
            console.error(
              `payment_intent.succeeded: could not re-validate this ${baseCents}-cent deposit capture against what quote ${quote.id} still owed; it was recorded WITHOUT that check`,
              { paymentIntent: intent.id },
            );
          } else if (piOutstanding.alreadyRecorded) {
            // A redelivery, or client-portal's confirm got here first. The
            // judgement was made when this intent was first banked; making it
            // again against a ledger that now carries this very payment would
            // report the whole capture as an excess.
            console.log(
              `payment_intent.succeeded: ${intent.id} is already in the books; capture re-validation skipped (it ran when the payment was first recorded)`,
            );
          } else {
            const verdict = judgeDepositCapture({
              requiredCents: piRequiredCents,
              alreadyPaidCents: piOutstanding.alreadyPaidCents,
              heldCents: piOutstanding.heldCents,
              capturedCents: baseCents,
            });
            if (verdict.overCaptured) {
              piCaptureNote = `${piCaptureNote}\n${overCaptureNote(verdict, baseCents)}`;
              console.error(
                `DEPOSIT OVER-COLLECTED — ${baseCents} cents settled on quote ${quote.id} but only ${verdict.outstandingCents} cents were still outstanding; ${verdict.excessCents} cents were taken for money this quote no longer owed`,
                {
                  paymentIntent: intent.id,
                  companyId: quote.company_id,
                  requiredCents: piRequiredCents,
                  alreadyPaidCents: piOutstanding.alreadyPaidCents,
                  heldCents: piOutstanding.heldCents,
                  outstandingCents: verdict.outstandingCents,
                  excessCents: verdict.excessCents,
                },
              );
            }
          }

          // invoices_stripe_pi_uk — UNIQUE (company_id, stripe_payment_intent_id)
          // WHERE stripe_payment_intent_id IS NOT NULL — IS the idempotency
          // guard. Deliberately not a "does one exist?" read: this event is
          // redelivered, and client-portal's confirm_deposit_payment inserts the
          // very same row from the browser whenever the method settles
          // instantly. A read can lose that race; the constraint cannot.
          const { data: depositInvoice, error: depErr } = await supabase
            .from("invoices")
            .insert({
              company_id: quote.company_id,
              // `|| null`, not `?? null`: client-portal writes customer_id into
              // this metadata as a string and an EMPTY one is not a uuid — it
              // reaches Postgres as 22P02 and takes the whole insert with it.
              customer_id: quote.customer_id ?? (md.customer_id || null),
              amount_due: baseCents,
              amount_paid: baseCents,
              status: "paid",
              currency: (intent.currency || "usd").toLowerCase(),
              paid_at: new Date().toISOString(),
              issued_at: new Date().toISOString(),
              stripe_payment_intent_id: intent.id,
              stripe_customer_id: typeof intent.customer === "string" ? intent.customer : null,
              description,
              notes: piCaptureNote,
            })
            .select("id")
            .maybeSingle();

          if (depErr && depErr.code === "23505") {
            // This exact payment intent is already in the books — an earlier
            // delivery of this event, or the portal's own confirm. Whoever
            // inserted it credited the ledger, so this MUST NOT fall through.
            console.log(`Deposit for payment intent ${intent.id} already recorded — ledger left alone`);
            // The CASH LEDGER is still attempted, on the same argument the
            // invoice branch already makes for its own payments row: a previous
            // writer may have banked the invoice and died before this, and the
            // row is guarded by a read AND by payments_stripe_charge_uk, so a
            // re-entry cannot produce a second one.
            const { data: existingInv, error: existingInvErr } = await supabase
              .from("invoices")
              .select("id, customer_id")
              .eq("company_id", quote.company_id)
              .eq("stripe_payment_intent_id", intent.id)
              .maybeSingle();
            if (existingInvErr) {
              console.error(
                `Deposit ${intent.id} already recorded but its invoice could not be re-read; cash-ledger row not attempted`,
                existingInvErr,
              );
            } else {
              await recordDepositPaymentRow({
                companyId: quote.company_id,
                customerId: existingInv?.customer_id ?? quote.customer_id ?? (md.customer_id || null),
                invoiceId: existingInv?.id ?? null,
                intentId: intent.id,
                chargeId,
                amountCents: intent.amount_received || baseCents,
                baseCents,
                feeCents: Number(md.surcharge_cents) || 0,
                isAch,
              });
            }
          } else if (depErr) {
            console.error(
              `DEPOSIT SETTLED BUT NOT RECORDED — ${baseCents} cents cleared for quote ${md.quote_id} and no invoice exists for it`,
              { paymentIntent: intent.id, error: depErr },
            );
          } else if (!depositInvoice) {
            console.error(
              `DEPOSIT SETTLED BUT NOT RECORDED — the deposit invoice insert for ${intent.id} returned no row; ${baseCents} cents are not in the books`,
              { quoteId: quote.id },
            );
          } else {
            // company_id EXPLICIT: the column is NOT NULL DEFAULT
            // auth_company_id(), which is null under the service role, so an
            // omitted tenant raises 22004 from set_company_id() and the invoice
            // renders a $0.00 subtotal against its real total.
            const { error: liErr } = await supabase.from("invoice_line_items").insert({
              company_id: quote.company_id,
              invoice_id: depositInvoice.id,
              description,
              quantity: 1,
              unit_amount: baseCents,
              amount: baseCents,
            });
            if (liErr) console.error("Error recording deposit line item:", liErr);

            // ── AND THE CASH LEDGER. ──
            // See recordDepositPaymentRow for why this row belongs here as well
            // as in client-portal's confirm_deposit_payment, and for what makes
            // the two safe to run in either order.
            await recordDepositPaymentRow({
              companyId: quote.company_id,
              customerId: quote.customer_id ?? (md.customer_id || null),
              invoiceId: depositInvoice.id,
              intentId: intent.id,
              chargeId,
              amountCents: intent.amount_received || baseCents,
              baseCents,
              feeCents: Number(md.surcharge_cents) || 0,
              isAch,
            });

            // The deposit ledger the rest of the app treats as authoritative
            // (QuoteDetail, JobDetail, InvoiceCreate and collect-deposit all
            // read quotes.deposit_paid_cents). Filtered on the quote's OWN
            // company_id, and the affected row count is CHECKED — a zero-row
            // UPDATE is a success in Postgres, so `if (error)` alone cannot tell
            // "credited" from "matched nothing".
            //
            // Credited from the RECONCILED prior balance when the re-validation
            // above produced one, not from the raw column: a ledger left
            // stale-high by a refund nothing decremented would otherwise be
            // added to and the overstatement made permanent. collect-deposit's
            // manual path repairs the column the same way and for the same
            // reason.
            const { data: ledgerRows, error: ledgerErr } = await supabase
              .from("quotes")
              .update({
                deposit_paid_cents:
                  (piOutstanding ? piOutstanding.alreadyPaidCents : Number(quote.deposit_paid_cents || 0)) + baseCents,
              })
              .eq("id", quote.id)
              .eq("company_id", quote.company_id)
              .select("id, deposit_paid_cents");
            if (ledgerErr) {
              console.error(
                `Deposit invoice recorded but quotes.deposit_paid_cents NOT credited for quote ${quote.id}; the next invoice will not deduct the ${baseCents} cents already paid`,
                ledgerErr,
              );
            } else if (!ledgerRows || ledgerRows.length === 0) {
              console.error(
                `Deposit invoice recorded but the ledger UPDATE matched NO ROWS for quote ${quote.id} in company ${quote.company_id}; ${baseCents} cents are paid and NOT credited`,
                { paymentIntent: intent.id },
              );
            } else {
              console.log(
                `Quote ${quote.id} deposit ledger credited ${baseCents} cents from ${intent.id} (now ${ledgerRows[0].deposit_paid_cents})`,
              );
            }

            // Only on a fresh record: a redelivery that hit 23505 above must not
            // send the customer a second receipt for one payment.
            await dispatchPaymentEmails({
              companyId: quote.company_id,
              amountPaidCents: baseCents,
              paymentType: "quote_deposit",
              reference: quote.quote_number ? `Quote #${quote.quote_number}` : null,
              customerId: quote.customer_id ?? (md.customer_id || null),
              customerEmailFallback: null,
            });
          }

          // A paid deposit is the customer's yes (QT-09). This branch never
          // approved at all, so a portal deposit left the quote waiting.
          // Asked of the ledger after the credit, on the 23505 path too.
          await approveQuoteForPaidDeposit(supabase, "stripe-webhook", {
            quoteId: quote.id,
            companyId: quote.company_id,
          });

          // The money landed. Same ordering argument as the checkout path: the
          // hold comes off AFTER the invoice and the ledger credit, and it comes
          // off on the 23505 (already recorded) path too — whoever inserted that
          // row credited the ledger, so the hold has done its job either way.
          await resolveDepositHold({
            quoteId: quote.id,
            eventCompanyId,
            stripeObjectId: intent.id,
            resolution: "settled",
            note: "payment_intent.succeeded: settled and recorded",
            context: { paymentIntent: intent.id },
          });
        } else if (md.type === "invoice_payment_batch" && md.source === "collect_payment_saved") {
          // IP-57: Collect Payment charged a saved payment method (card or ACH
          // bank account) across one or more invoices. A saved bank account
          // answers "processing" on Collect Payment and settles here days later;
          // a saved card settles synchronously in manage-invoices and also lands
          // here, so every allocation goes through decideIntentCredit + CAS +
          // per-invoice payments ledger guard.
          const allocations = parseBatchAllocations(md);
          if (allocations.length === 0) {
            console.error(
              `${event.type}: collect_payment_saved batch ${intent.id} carried no usable allocations (${baseCents} cents)`,
            );
            break;
          }

          if (!settled) {
            for (const alloc of allocations) {
              const allocQuery = supabase
                .from("invoices")
                .select("id, company_id, notes, status, stripe_payment_intent_id")
                .eq("id", alloc.invoiceId);
              if (eventCompanyId) allocQuery.eq("company_id", eventCompanyId);
              const { data: inv, error: invErr } = await allocQuery.maybeSingle();
              if (invErr) {
                throw new Error(
                  `${event.type}: batch invoice ${alloc.invoiceId} lookup failed (${invErr.message})`,
                );
              }
              if (!inv) {
                console.error(`${event.type}: batch invoice ${alloc.invoiceId} not found`, { paymentIntent: intent.id });
                continue;
              }
              const disp = settledPaymentDisposition({
                status: inv.status,
                source: md.source,
                creditedByThisIntent: inv.stripe_payment_intent_id === intent.id,
              });
              if (disp.kind === "hold") continue;
              const line = inFlightPaymentNote(alloc.cents, isAch);
              const prior = inv.notes?.trim();
              if (prior && prior.includes(line)) continue;
              const { error: noteErr } = await supabase
                .from("invoices")
                .update({ notes: prior ? `${prior}\n${line}` : line })
                .eq("id", inv.id)
                .eq("company_id", inv.company_id);
              if (noteErr) {
                console.error(`${event.type}: failed to note in-flight batch payment on invoice ${inv.id}`, noteErr);
              }
            }
            break;
          }

          const surchargeCents = Number(md.surcharge_cents) || 0;
          const surchargeInvoiceId = md.surcharge_invoice_id || "";
          const paidByBank = md.payment_type ? md.payment_type !== "card" : isAch;
          let newlyCreditedCount = 0;
          let newlyCreditedBaseCents = 0;
          let firstCreditedInvoice: {
            company_id: string;
            customer_id: string | null;
            invoice_number: number | null;
          } | null = null;

          for (const [index, alloc] of allocations.entries()) {
            const allocQuery = supabase
              .from("invoices")
              .select("id, company_id, customer_id, invoice_number, amount_due, amount_paid, notes, stripe_payment_intent_id, status")
              .eq("id", alloc.invoiceId);
            if (eventCompanyId) allocQuery.eq("company_id", eventCompanyId);
            const { data: inv, error: invErr } = await allocQuery.maybeSingle();
            if (invErr) {
              throw new Error(
                `${event.type}: batch invoice ${alloc.invoiceId} lookup failed; ${alloc.cents} cents NOT credited (${invErr.message})`,
              );
            }
            if (!inv) {
              console.error(
                `${event.type}: batch invoice ${alloc.invoiceId} not found${eventCompanyId ? ` in company ${eventCompanyId}` : ""}; ${alloc.cents} cents NOT credited`,
                { paymentIntent: intent.id },
              );
              continue;
            }

            const fee = inv.id === surchargeInvoiceId ? surchargeCents : 0;
            const disp = settledPaymentDisposition({
              status: inv.status,
              source: md.source,
              creditedByThisIntent: inv.stripe_payment_intent_id === intent.id,
            });
            if (disp.kind === "hold") {
              const notice = heldPaymentNotice({
                cents: alloc.cents,
                invoiceStatus: disp.invoiceStatus,
                origin: disp.origin,
                invoiceNumber: inv.invoice_number,
                invoiceId: inv.id,
                paidAtUnix: intent.created,
              });
              const { data: existingHeld, error: heldReadErr } = await supabase
                .from("payments")
                .select("id")
                .eq("stripe_payment_intent_id", intent.id)
                .is("invoice_id", null)
                .limit(1);
              if (heldReadErr) {
                throw new Error(`${event.type}: held-payment ledger lookup failed for ${intent.id} (${heldReadErr.message})`);
              }
              if (!existingHeld || existingHeld.length === 0) {
                const { error: holdPayErr } = await supabase.from("payments").insert({
                  company_id: inv.company_id,
                  invoice_id: null,
                  customer_id: inv.customer_id ?? (md.customer_id || null),
                  amount_cents: alloc.cents + fee,
                  net_cents: alloc.cents,
                  fee_cents: fee,
                  method: paidByBank ? "ach" : "card",
                  status: "succeeded",
                  notes: notice.ledgerNote,
                  stripe_payment_intent_id: intent.id,
                  stripe_event_id: index === 0 ? event.id : null,
                });
                if (holdPayErr && holdPayErr.code !== "23505") {
                  throw new Error(`${event.type}: held batch payment insert failed for ${intent.id} (${holdPayErr.message})`);
                }
              }
              const prior = inv.notes?.trim();
              if (!prior || !prior.includes(notice.invoiceNote)) {
                const { error: noteErr } = await supabase
                  .from("invoices")
                  .update({ notes: prior ? `${prior}\n${notice.invoiceNote}` : notice.invoiceNote })
                  .eq("id", inv.id)
                  .eq("company_id", inv.company_id);
                if (noteErr) console.error(`${event.type}: failed to note held batch payment on ${inv.id}`, noteErr);
              }
              await dispatchPaymentEmails({
                companyId: inv.company_id,
                amountPaidCents: alloc.cents,
                paymentType: "invoice_payment",
                reference: null,
                customerId: inv.customer_id ?? (md.customer_id || null),
                customerEmailFallback: null,
                held: notice,
              });
              continue;
            }

            const { data: booked, error: bookedErr } = await supabase
              .from("payments")
              .select("id")
              .eq("stripe_payment_intent_id", intent.id)
              .eq("invoice_id", inv.id)
              .limit(1);
            if (bookedErr) {
              throw new Error(
                `${event.type}: could not read the payments ledger for batch ${intent.id} invoice ${inv.id} (${bookedErr.message})`,
              );
            }

            const decision = decideIntentCredit({
              intentId: intent.id,
              baseCents: alloc.cents,
              surchargeCents: fee,
              surchargeOnInvoice: fee > 0,
              nowIso: new Date().toISOString(),
              invoice: {
                amount_due: inv.amount_due,
                amount_paid: inv.amount_paid,
                stripe_payment_intent_id: inv.stripe_payment_intent_id ?? null,
              },
              ledgerBooked: (booked || []).length > 0,
            });

            let ledger: IntentLedgerRow | null = null;
            if (decision.kind === "guard_unreadable") {
              throw new Error(`${event.type}: ledger guard unreadable for batch ${intent.id} invoice ${inv.id}`);
            } else if (decision.kind === "already_recorded") {
              console.log(`Batch invoice ${inv.id} already credited for ${intent.id} — skipping`);
              if (decision.writeLedgerRow) ledger = decision.ledger;
            } else {
              const patch = decision.invoicePatch;
              const casUpdate = supabase
                .from("invoices")
                .update({
                  status: patch.status,
                  amount_due: patch.amount_due,
                  amount_paid: patch.amount_paid,
                  paid_at: patch.paid_at,
                  stripe_payment_intent_id: patch.stripe_payment_intent_id,
                })
                .eq("id", inv.id)
                .eq("company_id", inv.company_id)
                .eq("amount_paid", decision.casFrom.amount_paid)
                .eq("amount_due", decision.casFrom.amount_due);
              if (decision.casFrom.stripe_payment_intent_id) {
                casUpdate.eq("stripe_payment_intent_id", decision.casFrom.stripe_payment_intent_id);
              } else {
                casUpdate.is("stripe_payment_intent_id", null);
              }
              const { data: credited, error: creditErr } = await casUpdate.select("id");
              if (creditErr) {
                throw new Error(
                  `${event.type}: failed to credit batch invoice ${inv.id} for ${intent.id} (${creditErr.message})`,
                );
              }
              if (!credited || credited.length === 0) {
                const { data: curInv, error: curErr } = await supabase
                  .from("invoices")
                  .select("stripe_payment_intent_id")
                  .eq("id", inv.id)
                  .eq("company_id", inv.company_id)
                  .maybeSingle();
                if (curErr) {
                  throw new Error(
                    `${event.type}: re-read after CAS miss failed for batch invoice ${inv.id} (${curErr.message})`,
                  );
                }
                if (curInv?.stripe_payment_intent_id === intent.id) {
                  console.log(`Batch invoice ${inv.id} was already credited for ${intent.id} concurrently`);
                  ledger = decision.ledger;
                } else {
                  throw new Error(
                    `${event.type}: CAS missed on batch invoice ${inv.id} for ${intent.id}; retrying`,
                  );
                }
              } else {
                newlyCreditedCount += 1;
                newlyCreditedBaseCents += alloc.cents;
                if (!firstCreditedInvoice) {
                  firstCreditedInvoice = {
                    company_id: inv.company_id,
                    customer_id: inv.customer_id ?? (md.customer_id || null),
                    invoice_number: inv.invoice_number ?? null,
                  };
                }
                ledger = decision.ledger;
                if (decision.feeLineCents > 0) {
                  const { error: feeErr } = await supabase.from("invoice_line_items").insert({
                    company_id: inv.company_id,
                    invoice_id: inv.id,
                    description: md.surcharge_label || "Credit Card Processing Fee",
                    quantity: 1,
                    unit_amount: decision.feeLineCents,
                    amount: decision.feeLineCents,
                  });
                  if (feeErr) console.error("Error recording batch surcharge line item:", feeErr);
                }
              }
            }

            if (ledger) {
              const customerIdForRow = inv.customer_id ?? (md.customer_id || null);
              if (!customerIdForRow) {
                console.error(`payments row NOT written for batch ${intent.id} invoice ${inv.id}: missing customer_id`);
              } else {
                const { error: payErr } = await supabase.from("payments").insert({
                  company_id: inv.company_id,
                  invoice_id: inv.id,
                  customer_id: customerIdForRow,
                  amount_cents: ledger.amount_cents,
                  net_cents: ledger.net_cents,
                  fee_cents: ledger.fee_cents,
                  method: paidByBank ? "ach" : "card",
                  status: "succeeded",
                  notes: paidByBank ? "Bank transfer settled (Collect Payment)" : "Saved card payment (Collect Payment)",
                  stripe_payment_intent_id: ledger.stripe_payment_intent_id,
                  stripe_event_id: index === 0 ? event.id : null,
                });
                if (payErr && payErr.code !== "23505") {
                  throw new Error(
                    `Batch invoice ${inv.id} credited for ${intent.id} but payments row failed (${payErr.message}); Stripe redelivery will repair`,
                  );
                }
              }
            }
          }

          if (newlyCreditedCount > 0 && firstCreditedInvoice) {
            await dispatchPaymentEmails({
              companyId: firstCreditedInvoice.company_id,
              amountPaidCents: newlyCreditedBaseCents,
              paymentType: "invoice_payment",
              reference: newlyCreditedCount > 1
                ? `${newlyCreditedCount} invoices`
                : firstCreditedInvoice.invoice_number
                ? `Invoice #${firstCreditedInvoice.invoice_number}`
                : null,
              customerId: firstCreditedInvoice.customer_id,
              customerEmailFallback: null,
            });
          }
        } else if (md.invoice_id) {
          const invoiceQuery = supabase
            .from("invoices")
            // status decides whether this money may be applied at all. Without
            // it every payment here would be held; invoice-payable-wiring.test.ts
            // is what notices.
            .select("id, company_id, customer_id, invoice_number, amount_due, amount_paid, notes, stripe_payment_intent_id, status")
            .eq("id", md.invoice_id);
          if (eventCompanyId) invoiceQuery.eq("company_id", eventCompanyId);
          const { data: invoice, error: invoiceErr } = await invoiceQuery.maybeSingle();
          // As above: nothing written yet, so throw and let Stripe redeliver
          // rather than answer 200 to a payment we failed to look up.
          if (invoiceErr) {
            throw new Error(
              `${event.type}: invoice ${md.invoice_id} lookup failed; ${baseCents} cents are NOT credited (${invoiceErr.message})`,
            );
          }
          if (!invoice) {
            console.error(
              `${event.type}: invoice ${md.invoice_id} not found${eventCompanyId ? ` in company ${eventCompanyId}` : ""}; ${baseCents} cents NOT credited`,
              { paymentIntent: intent.id },
            );
            break;
          }

          // IP-01. This branch wrote `status: paid` without ever reading status,
          // so a VOID invoice paid from an old portal link became paid. Whether
          // the money may be applied is decided by the rule confirm_payment asks
          // too. Two things mint the intents that land here: the portal (source
          // "client_portal") and the office's auto_charge (source "autopay", or
          // none on intents minted before IP-02). For an ACH
          // autopay debit this branch is the ONLY writer of that money, so the
          // source is what lets an office charge on a draft keep crediting as it
          // always has while a portal payment on a draft, and anything on a void
          // invoice, is held. An invoice already carrying this intent was
          // credited by it, and a redelivery after a later void stays a no-op.
          const disposition = settledPaymentDisposition({
            status: invoice.status,
            source: md.source,
            creditedByThisIntent: invoice.stripe_payment_intent_id === intent.id,
          });

          if (!settled) {
            if (disposition.kind === "hold") {
              // No "received and clearing" note: it reads as "this will be
              // applied", and it will not be. The settled event writes the note
              // that says what happened.
              console.warn(
                `${event.type}: ${baseCents} cents in flight (${intent.id}) against invoice ${invoice.id}, which is ${disposition.invoiceStatus}; it will be HELD, not applied, when it settles`,
              );
              break;
            }
            // In flight. There is no invoice_status that means "clearing" —
            // the enum is (draft, sent, partial, paid, void, bad_debt, refunded,
            // partially_refunded) and inventing one raises 22P02 — so the
            // balance is left telling the truth and the customer is told what is
            // happening in the notes, which the portal renders on the invoice.
            // Without this an ACH payer sees an untouched balance for days and
            // pays again.
            // One spelling, shared with the checkout path — see the note on
            // inFlightPaymentNote. Two spellings would append the same fact
            // twice for a payment that arrives by both roads.
            const line = inFlightPaymentNote(baseCents, isAch);
            const prior = invoice.notes?.trim();
            if (prior && prior.includes(line)) {
              console.log(`Invoice ${invoice.id} already notes the in-flight payment ${intent.id}`);
            } else {
              const { data: noted, error: noteErr } = await supabase
                .from("invoices")
                .update({ notes: prior ? `${prior}\n${line}` : line })
                .eq("id", invoice.id)
                .eq("company_id", invoice.company_id)
                .select("id");
              if (noteErr) {
                console.error(`Could not note the in-flight payment on invoice ${invoice.id}`, noteErr);
              } else if (!noted || noted.length === 0) {
                console.error(
                  `In-flight payment note matched NO ROWS on invoice ${invoice.id} in company ${invoice.company_id}`,
                  { paymentIntent: intent.id },
                );
              } else {
                console.log(`Invoice ${invoice.id}: ${baseCents} cents in flight (${intent.id})`);
              }
            }
            break;
          }

          if (disposition.kind === "hold") {
            const notice = heldPaymentNotice({
              cents: baseCents,
              invoiceStatus: disposition.invoiceStatus,
              origin: disposition.origin,
              invoiceNumber: invoice.invoice_number,
              invoiceId: invoice.id,
              paidAtUnix: intent.created,
            });
            console.error(
              `PAID AN INVOICE THAT IS ${disposition.invoiceStatus.toUpperCase()} (${disposition.origin}) -- ${baseCents} cents NOT applied to invoice ${invoice.id}`,
              { paymentIntent: intent.id, companyId: invoice.company_id },
            );

            // The invoice's figures do not move. The cash still goes in the
            // ledger, because refund_charge refuses a charge with no payments row
            // owned by the tenant, and with invoice_id null ON PURPOSE: linked, a
            // refund would run applyRefundToInvoice against the void invoice and
            // turn it "refunded". Same guards as the credit path below.
            if (!invoice.customer_id) {
              console.error(
                `payments row NOT written for held ${intent.id}: invoice ${invoice.id} has no customer_id (the column is NOT NULL)`,
              );
            } else {
              const { data: heldBooked, error: heldBookedErr } = await supabase
                .from("payments")
                .select("id")
                .eq("stripe_payment_intent_id", intent.id)
                .limit(1);
              if (heldBookedErr) {
                console.error(
                  `Could not check the payments ledger for held ${intent.id}; NOT inserting a payment row`,
                  heldBookedErr,
                );
              } else if (heldBooked && heldBooked.length > 0) {
                console.log(`Held payment ${intent.id} already in the payments ledger`);
              } else {
                const { error: heldPayErr } = await supabase.from("payments").insert({
                  company_id: invoice.company_id,
                  invoice_id: null,
                  customer_id: invoice.customer_id,
                  amount_cents: intent.amount_received || baseCents,
                  net_cents: baseCents,
                  fee_cents: Number(md.surcharge_cents) || 0,
                  method: isAch ? "ach" : "card",
                  status: "succeeded",
                  notes: notice.ledgerNote,
                  stripe_payment_intent_id: intent.id,
                  stripe_charge_id: chargeId,
                });
                if (heldPayErr && heldPayErr.code === "23505") {
                  console.log(`Held payment for charge ${chargeId} already in the ledger — skipping`);
                } else if (heldPayErr) {
                  console.error(`Error recording the held payment row for ${intent.id}:`, heldPayErr);
                }
              }
            }

            // The one trace on the invoice itself, shown to the office on
            // InvoiceDetail and to the homeowner in the portal. confirm_payment
            // appends the identical line, so the second writer adds nothing.
            const heldPrior = invoice.notes?.trim();
            if (heldPrior && heldPrior.includes(notice.invoiceNote)) {
              console.log(`Invoice ${invoice.id} already notes the held payment ${intent.id}`);
            } else {
              const { data: heldNoted, error: heldNoteErr } = await supabase
                .from("invoices")
                .update({ notes: heldPrior ? `${heldPrior}\n${notice.invoiceNote}` : notice.invoiceNote })
                .eq("id", invoice.id)
                .eq("company_id", invoice.company_id)
                .select("id");
              if (heldNoteErr) {
                console.error(`Could not note the held payment on invoice ${invoice.id}`, heldNoteErr);
              } else if (!heldNoted || heldNoted.length === 0) {
                console.error(
                  `Held payment note matched NO ROWS on invoice ${invoice.id} in company ${invoice.company_id}`,
                  { paymentIntent: intent.id },
                );
              }
            }

            // ALWAYS, whether or not this delivery wrote the ledger row:
            // confirm_payment may have booked it first and it sends no email.
            // payment_intent.succeeded is claimed once per event id in
            // stripe_webhook_events, so the office hears about it exactly once.
            await dispatchPaymentEmails({
              companyId: invoice.company_id,
              amountPaidCents: baseCents,
              paymentType: "invoice_payment",
              reference: null,
              customerId: invoice.customer_id ?? (md.customer_id || null),
              customerEmailFallback: null,
              held: notice,
            });
            break;
          }

          // ── ONE CREDIT PER INTENT, WHICHEVER WRITER GETS THERE FIRST (IP-02) ──
          //
          // Three writers credit an intent that carries invoice_id: this branch,
          // client-portal's confirm_payment and manage-invoices auto_charge. This
          // branch used to ask only whether the invoice's stamp was this intent.
          // auto_charge wrote no stamp, so every successful Charge Card was
          // credited twice once this event arrived. And the stamp holds only the
          // latest intent, so a late retry for one that a later payment had
          // overwritten was credited again.
          //
          // The decision is _shared/intent-credit.ts, the one the other two
          // writers make. It reads the payments ledger, which holds every intent,
          // ahead of the stamp, and that read comes BEFORE anything is written, so
          // a failure throws with nothing to undo: the dedup claim is released and
          // Stripe redelivers.
          //
          // Deliberately NOT filtered by company_id. A Stripe intent id is
          // globally unique, and a company filter could only hide an existing row
          // and turn the guard into a double credit. A guard reads wider than it
          // writes.
          const { data: booked, error: bookedErr } = await supabase
            .from("payments")
            .select("id")
            .eq("stripe_payment_intent_id", intent.id)
            .limit(1);
          if (bookedErr) {
            throw new Error(
              `${event.type}: could not read the payments ledger for ${intent.id}; ${baseCents} cents are NOT credited to invoice ${invoice.id} (${bookedErr.message})`,
            );
          }
          const decision = decideIntentCredit({
            intentId: intent.id,
            baseCents,
            surchargeCents: Number(md.surcharge_cents) || 0,
            // auto_charge books its fee onto the invoice and says so; a portal
            // surcharge is a processor fee and never invoice credit.
            surchargeOnInvoice: md.fee_on_invoice === "1",
            nowIso: new Date().toISOString(),
            invoice: {
              amount_due: invoice.amount_due,
              amount_paid: invoice.amount_paid,
              stripe_payment_intent_id: invoice.stripe_payment_intent_id ?? null,
            },
            ledgerBooked: (booked || []).length > 0,
          });

          let newlyCredited = false;
          let ledger: IntentLedgerRow | null = null;
          if (decision.kind === "guard_unreadable") {
            // Unreachable: the read above either failed and threw or answered.
            throw new Error(`${event.type}: the ledger guard for ${intent.id} could not be read; ${baseCents} cents are NOT credited`);
          } else if (decision.kind === "already_recorded") {
            console.log(`Invoice ${invoice.id} already credited for ${intent.id} — not crediting it twice`);
            // The stamp is there but the row is not: the writer that credited it
            // died before booking it, or has not yet. Repair it below.
            if (decision.writeLedgerRow) ledger = decision.ledger;
          } else {
            // COMPARE AND SET. The patch was computed from the row read above, so
            // the UPDATE is allowed to land only while that row still holds the
            // totals and the stripe_payment_intent_id the read saw. Two concurrent
            // deliveries of this event therefore cannot both credit, and a
            // genuinely different payment that landed in between cannot be
            // overwritten by a total computed before it existed.
            //
            // The stamp is written as two explicit filters rather than one
            // `.or(is.null,neq)`: `neq` on a NULL column matches nothing in SQL,
            // so the null case needs its own filter anyway, and a literal column
            // filter is something schema:audit can actually check.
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
            const { data: credited, error: creditErr } = await creditUpdate.select("id, amount_paid, status");
            // Nothing has been written for this intent yet, so a failed credit
            // THROWS, before the ledger insert below can run. A payments row for a
            // credit that did not land would answer "already recorded" to every
            // redelivery and to the portal, and the invoice would keep its full
            // balance for good. See THE INVARIANT in _shared/intent-credit.ts.
            if (creditErr) {
              throw new Error(
                `PAID BUT NOT CREDITED — invoice ${invoice.id} update failed for ${intent.id}; nothing was written, so Stripe's redelivery credits it (${creditErr.message})`,
              );
            }
            if (!credited || credited.length === 0) {
              // Something moved the invoice after it was read. If it was this
              // intent (the portal's confirm or auto_charge got there first), the
              // credit is done and only its ledger row may be missing. Anything
              // else is decided again from the top on redelivery.
              const { data: after, error: afterErr } = await supabase
                .from("invoices")
                .select("id, amount_due, amount_paid, stripe_payment_intent_id")
                .eq("id", invoice.id)
                .eq("company_id", invoice.company_id)
                .maybeSingle();
              if (afterErr) {
                throw new Error(
                  `PAID BUT NOT CREDITED — the credit for invoice ${invoice.id} matched no row and the invoice could not be read again (${afterErr.message}); Stripe's redelivery decides again`,
                );
              }
              if (after?.stripe_payment_intent_id !== intent.id) {
                throw new Error(
                  `PAID BUT NOT CREDITED — the credit UPDATE for invoice ${invoice.id} in company ${invoice.company_id} matched NO ROWS for ${intent.id}; nothing was written, so Stripe's redelivery decides again`,
                );
              }
              console.log(`Invoice ${invoice.id} was credited for ${intent.id} by the other writer while this delivery ran`);
              ledger = decision.ledger;
            } else {
              newlyCredited = true;
              ledger = decision.ledger;
              console.log(
                `Invoice ${invoice.id} credited ${baseCents} cents from ${intent.id} (total ${credited[0].amount_paid}, ${credited[0].status})`,
              );
              // The fee line for an autopay surcharge, which raised amount_due
              // above. Only the writer whose credit landed adds it, so there is
              // never a second one.
              if (decision.feeLineCents > 0) {
                const { error: feeLineErr } = await supabase.from("invoice_line_items").insert({
                  company_id: invoice.company_id,
                  invoice_id: invoice.id,
                  description: md.surcharge_label || "Credit Card Processing Fee",
                  quantity: 1,
                  unit_amount: decision.feeLineCents,
                  amount: decision.feeLineCents,
                });
                if (feeLineErr) {
                  console.error(
                    `Surcharge line item NOT recorded on invoice ${invoice.id} for ${intent.id}; its total includes a ${decision.feeLineCents}-cent fee with no line to explain it`,
                    feeLineErr,
                  );
                }
              }
            }
          }

          // The ledger row goes in only after THIS delivery's credit landed, or
          // when the invoice already carries this intent and the row is missing.
          // A retry of a delivery that credited and then died before this insert
          // therefore still repairs the ledger. payments_stripe_charge_uk —
          // UNIQUE (company_id, stripe_charge_id) WHERE NOT NULL — stops a second
          // row when the other writer books the same charge at the same moment.
          let ledgerInsertErr: { code?: string; message: string } | null = null;
          if (ledger) {
            if (!invoice.customer_id) {
              console.error(
                `payments row NOT written for ${intent.id}: invoice ${invoice.id} has no customer_id (the column is NOT NULL)`,
              );
            } else {
              // auto_charge says what paid; payment_method_types may list several.
              const paidByBank = md.payment_type ? md.payment_type !== "card" : isAch;
              const { error: payErr } = await supabase.from("payments").insert({
                company_id: invoice.company_id,
                invoice_id: invoice.id,
                customer_id: invoice.customer_id,
                amount_cents: intent.amount_received || ledger.amount_cents,
                net_cents: ledger.net_cents,
                fee_cents: ledger.fee_cents,
                method: paidByBank ? "ach" : "card",
                status: "succeeded",
                notes: md.source === "autopay"
                  ? "Autopay (Stripe)"
                  : paidByBank ? "Bank transfer settled (Stripe)" : "Paid by client in the customer portal",
                stripe_payment_intent_id: ledger.stripe_payment_intent_id,
                stripe_charge_id: chargeId,
              });
              if (payErr && payErr.code === "23505") {
                console.log(`Payment for charge ${chargeId} already in the ledger — skipping`);
              } else if (payErr) {
                ledgerInsertErr = payErr;
              }
            }
          }

          // Only for a credit this delivery made. When auto_charge or the
          // portal's confirm_payment credited the intent, that writer sent
          // these, and sending here too would mail the customer twice.
          if (newlyCredited) {
            await dispatchPaymentEmails({
              companyId: invoice.company_id,
              amountPaidCents: baseCents,
              paymentType: "invoice_payment",
              reference: invoice.invoice_number ? `Invoice #${invoice.invoice_number}` : null,
              customerId: invoice.customer_id ?? (md.customer_id || null),
              customerEmailFallback: null,
            });
          }

          // Thrown only now, after the emails. The redelivery finds the stamp,
          // writes the missing row, and sends nothing a second time.
          if (ledgerInsertErr) {
            throw new Error(
              `Invoice ${invoice.id} is credited for ${intent.id} but its payments row was NOT written (${ledgerInsertErr.message}); Stripe's redelivery writes it`,
            );
          }
        } else {
          // A PaymentIntent created by Checkout carries none of our metadata —
          // no payment_intent_data.metadata is set anywhere in this project — so
          // its money is credited by checkout.session.completed above and this
          // event is a no-op. Say so WITH the amount rather than falling through
          // in silence; silence is how every ACH payment went missing.
          console.log(
            `${event.type} ${intent.id}: no portal metadata (${baseCents} cents) — Checkout payments are credited by checkout.session.completed`,
          );
        }
        break;
      }

      // ── Refund processed ──
      case "charge.refunded": {
        const charge = event.data.object as Stripe.Charge;
        // Stripe reports the CUMULATIVE refunded total for the charge, in cents.
        const cumulativeRefundedCents = charge.amount_refunded || 0;
        const chargedCents = charge.amount || 0;
        const paymentIntentId =
          typeof charge.payment_intent === "string"
            ? charge.payment_intent
            : ((charge.payment_intent as Stripe.PaymentIntent | null)?.id ?? null);
        const context = { chargeId: charge.id, paymentIntentId, chargedCents, cumulativeRefundedCents, companyId: eventCompanyId };

        // ── THE LEDGER IS THE HIGH-WATER MARK; ONLY THE DIFFERENCE MOVES THE INVOICE (IP-05) ──
        //
        // This handler used to set amount_paid = min(amount_paid, charge.amount -
        // charge.amount_refunded), recomputing the WHOLE invoice from ONE charge.
        // A $680 invoice paid $200 in cash and $480 by card, with $100 of the
        // card refunded, ended at $380 paid, and the cash was gone. It never
        // touched payments.refunded_cents, and manage-invoices refund_charge takes
        // the same refund off the invoice itself.
        //
        // Now: the payments rows for this charge say how much of it is already
        // recorded, whoever recorded it. Only what Stripe's cumulative figure
        // adds to that is new (_shared/refund-ledger.ts). Each row's ledger moves
        // FIRST, by compare-and-set, and only when that UPDATE lands does this
        // delivery apply the difference to the invoice and un-credit a deposit
        // quote. The writer that did not move the ledger (manage-invoices, or an
        // earlier delivery) finds nothing left, so neither the invoice nor the
        // quote is decremented twice.
        //
        // By charge id first. Rows written by collect_payment, the Checkout batch
        // and Checkout deposits carry no charge id, only the intent, and a batch
        // has one row per invoice, so the intent is the second look.
        const readRows = async () => {
          const byCharge = supabase
            .from("payments")
            .select("id, company_id, invoice_id, amount_cents, fee_cents, refunded_cents, received_at")
            .eq("stripe_charge_id", charge.id)
            .order("received_at", { ascending: true })
            .order("id", { ascending: true });
          if (eventCompanyId) byCharge.eq("company_id", eventCompanyId);
          const { data: chargeRows, error: chargeRowsErr } = await byCharge;
          if (chargeRowsErr) {
            throw new Error(`charge.refunded: could not read the payments ledger for charge ${charge.id}; the refund is NOT recorded (${chargeRowsErr.message})`);
          }
          if ((chargeRows || []).length > 0 || !paymentIntentId) return chargeRows || [];
          const byIntent = supabase
            .from("payments")
            .select("id, company_id, invoice_id, amount_cents, fee_cents, refunded_cents, received_at")
            .eq("stripe_payment_intent_id", paymentIntentId)
            .order("received_at", { ascending: true })
            .order("id", { ascending: true });
          if (eventCompanyId) byIntent.eq("company_id", eventCompanyId);
          const { data: intentRows, error: intentRowsErr } = await byIntent;
          if (intentRowsErr) {
            throw new Error(`charge.refunded: could not read the payments ledger for intent ${paymentIntentId}; the refund is NOT recorded (${intentRowsErr.message})`);
          }
          return intentRows || [];
        };

        let rows = await readRows();
        if (new Set(rows.map((r) => r.company_id)).size > 1) {
          console.error(
            `charge.refunded: the payments rows for charge ${charge.id} belong to more than one company; NOTHING is recorded, reconcile by hand`,
            { ...context, rowIds: rows.map((r) => r.id) },
          );
          break;
        }

        if (rows.length > 0) {
          let finished = false;
          for (let attempt = 0; attempt < 3 && !finished; attempt++) {
            const plan = planChargeRefund(rows, cumulativeRefundedCents);
            if (plan.kind === "already_recorded") {
              console.log(
                `charge.refunded: ${cumulativeRefundedCents} cents refunded on ${charge.id} are already in the ledger (recorded by manage-invoices or an earlier delivery, with its deposit un-credit) — nothing to do`,
              );
              finished = true;
              break;
            }
            if (plan.unallocatedCents > 0) {
              console.error(
                `charge.refunded: Stripe reports ${plan.unallocatedCents} cents more refunded on ${charge.id} than its payments rows took in; that part is NOT recorded`,
                context,
              );
            }

            let replan = false;
            for (const step of plan.steps) {
              const row = rows.find((r) => r.id === step.rowId)!;
              // Read before this row's ledger moves. A throw here leaves this row
              // untouched, and a redelivery plans only what is still missing.
              let surchargeOnInvoice = false;
              if (row.invoice_id && (row.fee_cents || 0) > 0) {
                const { data: feeLines, error: feeLinesErr } = await supabase
                  .from("invoice_line_items")
                  .select("amount, description")
                  .eq("company_id", row.company_id)
                  .eq("invoice_id", row.invoice_id)
                  .ilike("description", `${SURCHARGE_LINE_PREFIX}%`);
                if (feeLinesErr) {
                  throw new Error(`charge.refunded: could not read the fee lines of invoice ${row.invoice_id}; the rest of the refund on ${charge.id} is NOT recorded (${feeLinesErr.message})`);
                }
                surchargeOnInvoice = surchargeOnInvoiceFrom(feeLines, row.fee_cents);
              }

              const { data: moved, error: ledgerErr } = await supabase
                .from("payments")
                .update({
                  refunded_cents: step.toCents,
                  status: ledgerRefundStatus(row.amount_cents, step.toCents),
                })
                .eq("id", row.id)
                .eq("company_id", row.company_id)
                .eq("refunded_cents", step.fromCents)
                .select("id");
              // Steps already finished are in the ledger, so a redelivery re-plans
              // only the rest.
              if (ledgerErr) {
                throw new Error(`charge.refunded: payments row ${row.id} could not record ${step.toCents - step.fromCents} refunded cents (${ledgerErr.message})`);
              }
              if (!moved || moved.length === 0) {
                // manage-invoices moved it after it was read. Read and plan again.
                replan = true;
                break;
              }

              // From here this delivery owns the refund on this row, and never
              // throws: a redelivery would find the ledger recorded and repair
              // nothing. A failure is logged for a human instead.
              if (!row.invoice_id) {
                console.warn(
                  `charge.refunded: payments row ${row.id} has no invoice (held or unlinked money); its ${step.toCents - step.fromCents}-cent refund is recorded in the ledger only`,
                  context,
                );
                continue;
              }
              const applied = await applyRefundDeltaToInvoice({
                invoiceId: row.invoice_id,
                companyId: row.company_id,
                delta: invoiceShareOfRefund(row, step.fromCents, step.toCents, surchargeOnInvoice),
                refunding: step,
                context: { ...context, paymentRowId: row.id },
              });
              // ── AND UN-CREDIT THE QUOTE. ──
              //
              // Only after the invoice write landed, and by what it actually
              // applied. Without it the refund lands on the invoice, the quote
              // ledger keeps the credit, and max(ledger, invoiceSum) hands the
              // stale ledger back to every guard that asks.
              if (applied) {
                await uncreditRefundedDeposit({
                  companyId: applied.company_id,
                  customerId: applied.customer_id,
                  description: applied.description,
                  refundedCents: applied.appliedBaseCents,
                  invoiceId: row.invoice_id,
                  context: { ...context, paymentRowId: row.id },
                });
              }
            }
            if (!replan) {
              finished = true;
              break;
            }
            rows = await readRows();
          }
          if (!finished) {
            console.error(
              `charge.refunded: the payments rows for ${charge.id} kept changing; the unrecorded part of ${cumulativeRefundedCents} refunded cents is NOT recorded`,
              context,
            );
          }
          break;
        }

        // ── No ledger row for this charge. ──
        if (!paymentIntentId) {
          console.error(
            `charge.refunded: charge ${charge.id} has no payments row and no payment intent; ${cumulativeRefundedCents} cents were refunded to the customer and NOTHING in the CRM records it`,
            context,
          );
          break;
        }
        // BOTH columns, and SCOPED. `.eq("stripe_invoice_id", ...)` alone
        // could only ever find a CHECKOUT-settled payment; every deposit
        // settled through the portal or through payment_intent.succeeded sets
        // stripe_payment_intent_id and leaves stripe_invoice_id NULL, so its
        // refund found nothing at all. See findInvoiceByStripeRef.
        const { data: inv, error: invoicesError, matchedOn } = await firstInvoiceMatch<{
          id: string;
          company_id: string;
          customer_id: string | null;
          description: string | null;
        }>([
          ["stripe_payment_intent_id", () => {
            const q = supabase
              .from("invoices")
              .select("id, company_id, customer_id, description")
              .eq("stripe_payment_intent_id", paymentIntentId)
              .limit(1);
            if (eventCompanyId) q.eq("company_id", eventCompanyId);
            return q;
          }],
          ["stripe_invoice_id", () => {
            const q = supabase
              .from("invoices")
              .select("id, company_id, customer_id, description")
              .eq("stripe_invoice_id", paymentIntentId)
              .limit(1);
            if (eventCompanyId) q.eq("company_id", eventCompanyId);
            return q;
          }],
        ]);

        // Nothing has been written, so a failed read throws and Stripe
        // redelivers. A discarded error is indistinguishable from "no invoice",
        // and leaves an invoice reading fully paid after the money went back.
        if (invoicesError) {
          throw new Error(
            `charge.refunded: could not find the invoice for payment intent ${paymentIntentId}; refund of ${cumulativeRefundedCents} cents is NOT reflected in the CRM (${(invoicesError as { message?: string }).message ?? "unknown error"})`,
          );
        }
        if (!inv) {
          // ── THE MISSING `else`. ──
          //
          // Both this handler and charge.dispute.created were
          // `else if (rows.length > 0)` with nothing after them, so a refund
          // on money this CRM could not locate was recorded NOWHERE and did
          // not even log. Money left the company's Stripe balance and every
          // screen in the product still said it was collected.
          console.error(
            `charge.refunded: NO INVOICE FOUND for payment intent ${paymentIntentId} on either stripe_payment_intent_id or stripe_invoice_id; ${cumulativeRefundedCents} cents were refunded to the customer and NOTHING in the CRM records it`,
            context,
          );
          break;
        }

        // With no ledger row there is no high-water mark, so only the event
        // itself can say what is new: previous_attributes.amount_refunded is the
        // figure before this refund. Without it nothing is applied. Guessing, as
        // the min() recompute did, is what erased other payments.
        const previousRefunded = (event.data as { previous_attributes?: { amount_refunded?: unknown } }).previous_attributes
          ?.amount_refunded;
        if (typeof previousRefunded !== "number") {
          console.error(
            `charge.refunded: charge ${charge.id} has no payments row and the event does not say how much was refunded before; the refund is NOT applied to invoice ${inv.id} — reconcile by hand`,
            { ...context, invoiceId: inv.id, matchedOn },
          );
          break;
        }
        const newlyRefundedCents = cumulativeRefundedCents - previousRefunded;
        if (newlyRefundedCents <= 0) {
          console.log(`charge.refunded: nothing new refunded on ${charge.id} (invoice ${inv.id})`);
          break;
        }
        const applied = await applyRefundDeltaToInvoice({
          invoiceId: inv.id,
          companyId: inv.company_id,
          delta: { paidDeltaCents: newlyRefundedCents, dueDeltaCents: 0 },
          context: { ...context, matchedOn },
        });
        if (applied) {
          await uncreditRefundedDeposit({
            companyId: applied.company_id,
            customerId: applied.customer_id,
            description: applied.description,
            refundedCents: applied.appliedBaseCents,
            invoiceId: inv.id,
            context: { ...context, matchedOn },
          });
        }
        break;
      }

      // ── Payment failed ──
      case "payment_intent.payment_failed": {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        const failureMessage = paymentIntent.last_payment_error?.message || "Payment failed";
        const failedMd = (paymentIntent.metadata || {}) as Record<string, string>;

        // An ACH debit that the bank returns arrives here, days after
        // payment_intent.processing put a hold on the quote. Nothing was ever
        // credited for it, so nothing is reversed — the hold is simply taken
        // off and the customer is left exactly where they were before they
        // paid, with the full deposit outstanding and collectable again.
        //
        // Without this the hold would still lapse on its own expiry, but it
        // would block a legitimate re-attempt for a fortnight after a failure
        // Stripe told us about immediately.
        if (failedMd.type === "quote_deposit" && failedMd.quote_id) {
          await resolveDepositHold({
            quoteId: failedMd.quote_id,
            eventCompanyId,
            stripeObjectId: paymentIntent.id,
            resolution: "released",
            note: `payment_intent.payment_failed: ${failureMessage}`,
            context: { paymentIntent: paymentIntent.id },
          });
        }

        // Find the invoice linked to this payment intent — on BOTH columns and
        // SCOPED to the tenant Stripe named, exactly as charge.refunded now is.
        const { data: failedInv, error: invoicesError } = await firstInvoiceMatch<{
          id: string;
          company_id: string;
        }>([
          ["stripe_payment_intent_id", () => {
            const q = supabase.from("invoices").select("id, company_id")
              .eq("stripe_payment_intent_id", paymentIntent.id).limit(1);
            if (eventCompanyId) q.eq("company_id", eventCompanyId);
            return q;
          }],
          ["stripe_invoice_id", () => {
            const q = supabase.from("invoices").select("id, company_id")
              .eq("stripe_invoice_id", paymentIntent.id).limit(1);
            if (eventCompanyId) q.eq("company_id", eventCompanyId);
            return q;
          }],
        ]);

        // Same shape as the refund handler: empty reads as "not our invoice",
        // so a swallowed error leaves a failed payment showing as outstanding
        // with no failure reason recorded against it.
        if (invoicesError) {
          console.error(
            `payment_intent.payment_failed: invoice lookup failed for ${paymentIntent.id}; failure NOT recorded on any invoice`,
            { error: invoicesError, failureMessage },
          );
        } else if (!failedInv) {
          // Not an error on its own — a deposit PaymentIntent that failed before
          // it ever settled has no invoice by design, and the hold release above
          // is the whole of the correct response. Said out loud WITH the reason,
          // because silence is how this handler's siblings lost real events.
          console.log(
            `payment_intent.payment_failed: no invoice is linked to ${paymentIntent.id}; nothing to note (${failureMessage})`,
          );
        } else {
          // `status: "failed"` is not a member of invoice_status — the enum is
          // (draft, sent, partial, paid, void, bad_debt, refunded,
          // partially_refunded) and Postgres answers 22P02, proven live. The
          // whole UPDATE was rejected, so the failure REASON never landed
          // either; this is not a cosmetic column problem.
          //
          // There is no honest mapping for it. A declined payment attempt does
          // not change what the invoice is: it is still outstanding, at
          // whatever draft/sent/partial state it already held, and inventing a
          // status would be Stripe's vocabulary overwriting this schema's.
          // Record the reason for the office and leave the status alone.
          //
          // XC-10. For the office only: the bank's decline reason went into the
          // customer's message, which the portal shows the homeowner. The
          // helper appends once, on the row's own company, and checks the rows.
          await appendStaffNoteToInvoice(
            failedInv.id,
            failedInv.company_id,
            paymentFailedStaffNote({ message: failureMessage, paymentIntentId: paymentIntent.id, atUnix: event.created }),
            { paymentIntent: paymentIntent.id, failureMessage },
          );
        }
        break;
      }

      // ── Dispute created ──
      case "charge.dispute.created": {
        const dispute = event.data.object as Stripe.Dispute;
        const disputedCharge = dispute.charge as string;

        // Look up the charge to find payment_intent
        const charge = await getStripe().charges.retrieve(disputedCharge);
        const paymentIntentId = charge.payment_intent as string;

        if (paymentIntentId) {
          // BOTH columns, SCOPED. A chargeback on a portal-settled deposit —
          // stripe_payment_intent_id set, stripe_invoice_id NULL — found nothing
          // under the old single-column lookup and, with no `else` below it, was
          // recorded nowhere and did not even log. On the one event in this file
          // that carries a RESPONSE DEADLINE.
          const { data: disputedInv, error: invoicesError } = await firstInvoiceMatch<{
            id: string;
            company_id: string;
          }>([
            ["stripe_payment_intent_id", () => {
              const q = supabase.from("invoices").select("id, company_id")
                .eq("stripe_payment_intent_id", paymentIntentId).limit(1);
              if (eventCompanyId) q.eq("company_id", eventCompanyId);
              return q;
            }],
            ["stripe_invoice_id", () => {
              const q = supabase.from("invoices").select("id, company_id")
                .eq("stripe_invoice_id", paymentIntentId).limit(1);
              if (eventCompanyId) q.eq("company_id", eventCompanyId);
              return q;
            }],
          ]);

          // A dispute has a response deadline. Losing it to an empty array that
          // was really a failed query means nobody in the CRM ever learns the
          // charge was contested.
          if (invoicesError) {
            console.error(
              `charge.dispute.created: invoice lookup failed for ${paymentIntentId}; dispute NOT recorded on any invoice`,
              { error: invoicesError, disputeId: dispute.id, reason: dispute.reason },
            );
          } else if (!disputedInv) {
            // ── THE MISSING `else`, on the handler that could least afford it. ──
            console.error(
              `charge.dispute.created: NO INVOICE FOUND for payment intent ${paymentIntentId} on either stripe_payment_intent_id or stripe_invoice_id; dispute ${dispute.id} for $${(dispute.amount / 100).toFixed(2)} (${dispute.reason || "unknown reason"}) is recorded NOWHERE in the CRM and it has a response deadline of ${dispute.evidence_details?.due_by ? new Date(dispute.evidence_details.due_by * 1000).toISOString() : "unknown"}`,
              {
                chargeId: disputedCharge,
                companyId: eventCompanyId,
                disputeStatus: dispute.status,
              },
            );
          } else {
            // Same 22P02 as payment_failed above: `disputed` is not in
            // invoice_status, so this UPDATE was rejected outright and the
            // dispute note never reached the row — on an event that carries a
            // response deadline.
            //
            // Nor is there a status to move to. The customer has paid; a bank
            // is contesting it. Reversing to `void` or `refunded` would state
            // an outcome that has not happened, and `bad_debt` is a
            // write-off decision a human makes. The dispute is recorded for the
            // office against the invoice and the status is left telling the
            // truth about the money as it stands.
            //
            // XC-10. For the office only, with the deadline: the reason and
            // amount went into the customer's message, which the portal shows
            // the homeowner. The helper appends once, on the row's own company,
            // and checks the rows, since a lost dispute note has a deadline.
            await appendStaffNoteToInvoice(
              disputedInv.id,
              disputedInv.company_id,
              disputeOpenedStaffNote({
                reason: dispute.reason,
                amountCents: dispute.amount,
                disputeId: dispute.id,
                dueByUnix: dispute.evidence_details?.due_by,
              }),
              { paymentIntentId, disputeId: dispute.id, reason: dispute.reason },
            );
          }
        }
        break;
      }

      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    // ── Stripe-hosted invoice payments (emailed invoices) ──
    // `finalize` sends a real Stripe Invoice; its payments emit invoice.paid /
    // invoice.payment_succeeded. Without these handlers the emailed-invoice
    // path never auto-marked paid — someone had to press Sync.
    //
    // XC-06. This branch used to set status and amount_paid and write NO
    // payments row, so the money could not be refunded in the app: refund_charge
    // and charge.refunded find money only through payments. It now books the
    // row. That makes a refund recordable, and Stripe's Invoice.amount_paid does
    // not move on a refund, so the invoice write below takes Stripe's figure net
    // of the refunds already recorded on this Stripe invoice's own rows
    // (_shared/hosted-invoice-payments.ts). A late or redelivered event can no
    // longer write a refunded invoice back to paid.
    if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
      const stripeInv = event.data.object as Stripe.Invoice;
      // Our rows store the Stripe Invoice id in stripe_invoice_id (the
      // checkout/PaymentIntent paths store a payment_intent id there, so
      // matching on this column is unambiguous for hosted invoices).
      //
      // SCOPED. This read drives an amount_paid UPDATE and it ran with no
      // company_id in a handler where RLS is off — the last unscoped sibling of
      // the four, and the only one that writes money. "Stripe ids are globally
      // unique" was already rejected as an argument at the deposit dedup read;
      // being consistent about it is the whole point of the rule.
      //
      // customer_id, invoice_number and notes are for the payments row and for
      // the note a held payment leaves on the invoice.
      const invQuery = supabase
        .from("invoices")
        .select("id, company_id, customer_id, invoice_number, notes, amount_due, amount_paid, status")
        .eq("stripe_invoice_id", stripeInv.id);
      if (eventCompanyId) invQuery.eq("company_id", eventCompanyId);
      const { data: inv, error: invError } = await invQuery.maybeSingle();

      // Nothing is written yet, so a failed read THROWS: the catch below
      // releases this event's dedup claim and Stripe redelivers. It used to log
      // and answer 200, which left a real emailed invoice unpaid in the CRM for
      // good.
      if (invError) {
        throw new Error(
          `${event.type}: lookup failed for Stripe invoice ${stripeInv.id}; payment of ${stripeInv.amount_paid || 0} cents NOT applied (${invError.message})`,
        );
      }
      if (!inv) {
        console.log(`invoice.paid for unknown Stripe invoice ${stripeInv.id} — skipping`);
      } else {
        // INVOICE FIRST, LEDGER SECOND. Both refund writers move
        // payments.refunded_cents before they move the invoice, so reading in
        // this order, and compare-and-setting on the invoice figures read above,
        // never pairs a refunded invoice with a ledger that does not show the
        // refund yet. A Stripe or ledger read that fails throws here, with
        // nothing written.
        const ledger = await readHostedInvoiceLedger(supabase, getStripe(), {
          companyId: inv.company_id,
          invoiceId: inv.id,
          stripeInvoiceId: stripeInv.id,
          // The webhook's client is the platform's; a connected account's
          // invoice payments are read on that account.
          requestOptions: event.account ? { stripeAccount: event.account } : undefined,
        });
        const settlement = hostedInvoiceSettlement({
          localStatus: inv.status,
          localPaidCents: inv.amount_paid,
          amountDueCents: stripeInv.amount_due || inv.amount_due || 0,
          stripePaidCents: stripeInv.amount_paid || 0,
          stripeSaysPaid: stripeInv.status === "paid",
          refundedCents: ledger.refundedCents,
        });

        if (settlement.kind === "hold") {
          // IP-01's rule for a void invoice, the same one the PaymentIntent
          // branch asks: the invoice's figures and status never move, the cash
          // goes in the ledger with invoice_id null (linked, a refund would turn
          // the void invoice "refunded"), and the office is told once.
          const heldCents = ledger.planned.reduce((sum, r) => sum + r.net_cents, 0);
          if (ledger.planned.length === 0) {
            console.error(
              `${event.type}: Stripe invoice ${stripeInv.id} reports payment but invoice ${inv.id} is ${settlement.invoiceStatus} and no settled Stripe payment was found to hold; nothing recorded`,
              { companyId: inv.company_id, stripePaidCents: stripeInv.amount_paid || 0 },
            );
          } else {
            const notice = heldPaymentNotice({
              cents: heldCents,
              invoiceStatus: settlement.invoiceStatus,
              origin: "Stripe-hosted invoice",
              invoiceNumber: inv.invoice_number,
              invoiceId: inv.id,
              paidAtUnix: stripeInv.status_transitions?.paid_at ?? event.created,
            });
            console.error(
              `PAID A STRIPE-HOSTED INVOICE THAT IS ${settlement.invoiceStatus.toUpperCase()} -- ${heldCents} cents NOT applied to invoice ${inv.id}`,
              { stripeInvoice: stripeInv.id, companyId: inv.company_id },
            );

            const { booked } = await bookHostedInvoicePayments(supabase, "stripe-webhook", {
              companyId: inv.company_id,
              invoiceId: null,
              customerId: inv.customer_id,
              rows: ledger.toInsert,
              notes: notice.ledgerNote,
            });

            const heldPrior = inv.notes?.trim();
            if (heldPrior && heldPrior.includes(notice.invoiceNote)) {
              console.log(`Invoice ${inv.id} already notes the held hosted-invoice payment`);
            } else {
              const { data: heldNoted, error: heldNoteErr } = await supabase
                .from("invoices")
                .update({ notes: heldPrior ? `${heldPrior}\n${notice.invoiceNote}` : notice.invoiceNote })
                .eq("id", inv.id)
                .eq("company_id", inv.company_id)
                .select("id");
              if (heldNoteErr) {
                console.error(`Could not note the held hosted-invoice payment on invoice ${inv.id}`, heldNoteErr);
              } else if (!heldNoted || heldNoted.length === 0) {
                console.error(
                  `Held hosted-invoice payment note matched NO ROWS on invoice ${inv.id} in company ${inv.company_id}`,
                  { stripeInvoice: stripeInv.id },
                );
              }
            }

            // invoice.paid and invoice.payment_succeeded both arrive for one
            // payment, each with its own event id. Only the delivery whose insert
            // landed tells the office.
            if (booked > 0) {
              await dispatchPaymentEmails({
                companyId: inv.company_id,
                amountPaidCents: ledger.toInsert.reduce((sum, r) => sum + r.net_cents, 0),
                paymentType: "invoice_payment",
                reference: null,
                customerId: inv.customer_id,
                customerEmailFallback: null,
                held: notice,
              });
            }
          }
        } else {
          if (settlement.changed) {
            // A compare-and-set on what was read. A refund, a counter payment or
            // the other hosted event landing in between changes one of these, and
            // the throw below lets the redelivery read it all again.
            const { data: marked, error } = await supabase
              .from("invoices")
              .update({
                status: settlement.status ?? inv.status,
                amount_paid: settlement.amountPaid,
                ...(settlement.status === "paid" ? { paid_at: new Date().toISOString() } : {}),
              })
              .eq("id", inv.id)
              .eq("company_id", inv.company_id)
              .eq("amount_paid", inv.amount_paid)
              .eq("status", inv.status)
              .select("id");
            // Row count CHECKED — an emailed invoice that stays unpaid in the CRM
            // because a zero-row UPDATE reported success is the "someone had to
            // press Sync" bug this branch was added to remove. Nothing is booked
            // yet on either throw.
            if (error) {
              throw new Error(`${event.type}: could not apply Stripe invoice ${stripeInv.id} to invoice ${inv.id} (${error.message})`);
            }
            if (!marked || marked.length === 0) {
              throw new Error(
                `${event.type}: invoice ${inv.id} changed while Stripe invoice ${stripeInv.id} was being applied; the redelivery re-reads it`,
              );
            }
            console.log(
              `Invoice ${inv.id} marked ${settlement.status} via Stripe hosted invoice (${settlement.amountPaid} cents paid, ${ledger.refundedCents} refunded here)`,
            );
          } else {
            console.log(
              `Invoice ${inv.id} already reflects Stripe invoice ${stripeInv.id} (${ledger.refundedCents} cents refunded here are kept)`,
            );
          }

          // The row refund_charge and charge.refunded need. A throw here, after
          // the invoice write, is deliberate: the redelivery finds the invoice
          // already reflecting Stripe (changed false) and only books the ledger,
          // and a redelivery after a refund nets it out and writes nothing.
          await bookHostedInvoicePayments(supabase, "stripe-webhook", {
            companyId: inv.company_id,
            invoiceId: inv.id,
            customerId: inv.customer_id,
            rows: ledger.toInsert,
            notes: "Paid on the Stripe-hosted invoice",
          });
        }
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error processing webhook:", error);
    // The dedup row was claimed BEFORE the handler ran, so a bare 500 here was
    // a one-way door: Stripe redelivers, the insert hits 23505, and the retry
    // is answered "duplicate ignored" — a failure that reports itself as a
    // success and loses the event for good. Release the claim first so the
    // redelivery re-runs the handler. (stripe-platform-webhook already does
    // this; the two endpoints share the table.)
    const { error: releaseError } = await supabase
      .from("stripe_webhook_events")
      .delete()
      .eq("event_id", event.id);
    if (releaseError) {
      console.error(`Could not release dedup claim for ${event.id}; Stripe's retry will be dropped as a duplicate`, releaseError);
    }
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
