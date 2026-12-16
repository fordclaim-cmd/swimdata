import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { assertRowInTenant, requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { newPortalToken, portalTokenExpiry, portalTokenIsLive } from "../_shared/portal-token.ts";
import { appUrl } from "../_shared/app-url.ts";
import { invokeFunction } from "../_shared/invoke-function.ts";
import {
  getConnectStatus,
  bindStripeToAccount,
  ConnectNotReadyError,
} from "../_shared/stripe-connect.ts";
import { chargeAttemptLeftNoMoneyInFlight, invoiceDeleteBlocker } from "../_shared/invoice-delete.ts";
import {
  invoiceVoidDecision,
  stripeVoidRefusal,
  VOIDABLE_INVOICE_STATUSES,
} from "../_shared/invoice-void.ts";
import { decideIntentCredit, type IntentCreditDecision } from "../_shared/intent-credit.ts";
import { sendPaymentEmails } from "../_shared/payment-emails.ts";
import { heldPaymentNotice } from "../_shared/invoice-payable.ts";
import { hostedInvoiceSettlement } from "../_shared/hosted-invoice-payments.ts";
import {
  bookHostedInvoicePayments,
  type HostedInvoiceLedger,
  readHostedInvoiceLedger,
} from "../_shared/hosted-invoice-ledger.ts";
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
import { isDepositInvoiceDescription, pickRefundedDepositQuote, type RefundableQuote } from "../_shared/deposit-refund.ts";
import { checkInvoiceLines } from "../_shared/invoice-lines.ts";
import {
  invoiceSendDecision,
  isStripeResourceMissing,
  stripeTwinFinalizeDecision,
  stripeTwinTotalsAgree,
} from "../_shared/invoice-send.ts";
import { mergeStripeInvoiceSync } from "../_shared/invoice-sync.ts";
import { invoiceWriteOffDecision } from "../_shared/invoice-write-off.ts";
import { ledgerInvoiceForCharge } from "../_shared/charge-invoice-link.ts";
import {
  enrollmentFields,
  monthlyServiceLookupKey,
  reusableMonthlyPrice,
  SUBSCRIPTION_INVITE_TYPE,
  subscriptionPeriod,
  toSubStatus,
} from "../_shared/subscription-enrollment.ts";
import { isOfficePayableInvoiceStatus } from "../_shared/invoice-payable.ts";
import { invoiceNoteColumnsPlan } from "../_shared/invoice-notes.ts";
import {
  IN_FLIGHT_LOOKBACK_SECONDS,
  inFlightChargeRefusal,
  type InFlightDecision,
  scanForInFlightInvoicePayment,
} from "../_shared/invoice-in-flight.ts";
import { batchAllocationMetadata } from "../_shared/batch-allocations.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

/**
 * Turn anything throwable into a sentence worth reading.
 *
 * Supabase rejects with a plain `{ message, code, details, hint }` object, so
 * `String(err)` on it yields "[object Object]" -- which is what every database
 * failure in this function used to report. The Postgres code and detail are the
 * useful part: "42703 column invoices.location_id does not exist" says exactly
 * what to fix, where "[object Object]" says nothing at all.
 */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const e = err as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    const parts = [
      typeof e.code === "string" && e.code ? `${e.code}` : null,
      typeof e.message === "string" && e.message ? e.message : null,
      typeof e.details === "string" && e.details ? e.details : null,
      typeof e.hint === "string" && e.hint ? `hint: ${e.hint}` : null,
    ].filter(Boolean);
    if (parts.length) return parts.join(" - ");
    try {
      return JSON.stringify(err);
    } catch {
      // Circular or otherwise unserialisable; fall through.
    }
  }
  return String(err);
}

// Stripe's subscription and invoice status vocabularies, and why each value
// maps where it does, live in _shared/subscription-enrollment.ts (toSubStatus)
// and _shared/invoice-sync.ts (toInvoiceStatus), so stripe-webhook and the tests
// read the same tables this function writes with.

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } }
  );

  try {
    // Auth check
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) throw new Error("Unauthorized");

    // Validate the JWT, resolve the caller's tenant, and enforce the same
    // admin-or-manager requirement as before. `supabase` above is SERVICE ROLE,
    // so RLS (including the restrictive tenant_fence) does not apply to it —
    // every statement below has to carry `company_id` itself.
    let caller;
    try {
      caller = await requireTenant(req, { roles: ["admin", "manager"] });
    } catch (authError) {
      // Keep the exact error strings/status mapping the frontend relies on.
      if (authError instanceof TenantAuthError && (authError.status === 401 || authError.status === 403)) {
        throw new Error(
          authError.status === 403 ? "Forbidden: admin or manager role required" : "Unauthorized",
        );
      }
      throw authError;
    }
    const userId = caller.userId;
    const companyId = caller.companyId;

    const body = await req.json();
    const { action } = body;

    // ── PLATFORM-WIDE STRIPE READS: BLOCKED UNTIL CONNECT ──
    //
    // list_payouts, get_payout_detail, list_charges and get_charge_detail read
    // the PLATFORM Stripe account. Every tenant's customer payments land there
    // today, so these hand back other companies' financial data -- charge
    // amounts, customer names, payout schedules -- to whoever asks. There is no
    // company_id to filter on, because Stripe cannot know which tenant a charge
    // belongs to until payments are routed through a connected account.
    //
    // Blocked rather than filtered, deliberately: filtering would mean
    // reconciling every Stripe object against our own `payments` rows, and a
    // partial reconciliation that silently drops a charge is worse than an
    // honest "not available yet" -- it looks like the money is missing.
    //
    // Returns 200 with empty collections so the UI shows an empty state and the
    // reason, rather than an error banner.
    const PLATFORM_WIDE_ACTIONS = [
      "list_payouts",
      "get_payout_detail",
      "list_charges",
      "get_charge_detail",
    ];
    if (PLATFORM_WIDE_ACTIONS.includes(action)) {
      const { data: co, error: coErr } = await supabase
        .from("companies")
        .select("connect_charges_enabled")
        .eq("id", companyId)
        .maybeSingle();
      if (coErr) {
        console.error("[manage-invoices] connect-gate: companies lookup failed; treating the platform-wide read as NOT enabled", { companyId, error: coErr });
      }

      if (!co?.connect_charges_enabled) {
        console.warn("[manage-invoices] platform-wide read blocked (Connect not enabled)", {
          companyId,
          action,
        });
        return new Response(
          JSON.stringify({
            error: "connect_required",
            message:
              "Charge and payout history becomes available once your Stripe account is connected.",
            payouts: [],
            charges: [],
            balance: null,
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    }

    // ── CHECK STRIPE CONNECTION ──
    if (action === "check_stripe") {
      const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
      if (!stripeKey) {
        return new Response(JSON.stringify({ connected: false, reason: "No Stripe key configured" }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Validate key format
      const keyType = stripeKey.startsWith("sk_live_") ? "live"
        : stripeKey.startsWith("sk_test_") ? "test"
        : stripeKey.startsWith("rk_live_") ? "restricted_live"
        : stripeKey.startsWith("rk_test_") ? "restricted_test"
        : "unknown";

      if (keyType === "unknown") {
        return new Response(JSON.stringify({ connected: false, reason: "Invalid key format. Expected sk_live_, sk_test_, rk_live_, or rk_test_ prefix." }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Try a lightweight API call that works with most key types
      try {
        const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });
        // List customers with limit 1 — most restricted keys allow this
        await stripe.customers.list({ limit: 1 });
        return new Response(JSON.stringify({
          connected: true,
          key_type: keyType,
          mode: keyType.includes("live") ? "live" : "test",
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : String(e);
        // If the error is about permissions, the key IS valid — just restricted
        if (errMsg.includes("does not have the required permissions")) {
          return new Response(JSON.stringify({
            connected: true,
            key_type: keyType,
            mode: keyType.includes("live") ? "live" : "test",
            warning: "Restricted key — some features may be limited.",
          }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        console.error("[check_stripe] Error:", errMsg);
        return new Response(JSON.stringify({ connected: false, reason: errMsg }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Stripe is built ON FIRST USE, not up front.
    //
    // This used to be an eager `throw` that ran before EVERY action, so a
    // tenant without a Stripe key could not record a cash payment, void an
    // invoice, or edit one — none of which touch Stripe. It failed as an
    // opaque "Edge Function returned a non-2xx status code". Only the actions
    // that genuinely reach for Stripe should care whether it is configured.
    //
    // Every call site is `stripe.<resource>.<method>()`, so returning the real
    // resource object here keeps `this` bound correctly.
    // Which Stripe account this tenant's customer money goes to.
    //
    // Resolved up front, unconditionally, so the lazy proxy below can stay
    // synchronous -- a Proxy `get` trap cannot await. Deliberately NOT gated on
    // an allow-list of "actions that use Stripe": such a list is a thing to
    // forget to update, and forgetting means a charge quietly lands in the
    // PLATFORM account instead of the pool company's. One indexed primary-key
    // lookup is a cheap price for that not being possible.
    const connect = await getConnectStatus(supabase, companyId);

    // The checks the client below runs before it will exist, callable on their
    // own so an action can be refused before it writes anything. The order is
    // the order the office is told about problems in, and money.spec pins the
    // refusal codes it produces.
    const assertStripeReady = () => {
      if (!Deno.env.get("STRIPE_SECRET_KEY")) throw new Error("STRIPE_SECRET_KEY not configured");
      // Fail closed: no connected account means no client, so there is no
      // path that charges a card without a destination.
      if (!connect.accountId) {
        throw new ConnectNotReadyError(
          "not_connected",
          "Connect a Stripe account before taking card payments.",
        );
      }
      if (!connect.chargesEnabled) {
        throw new ConnectNotReadyError(
          "charges_disabled",
          "Your Stripe account is not finished verifying, so it cannot accept payments yet.",
        );
      }
    };

    let _stripe: Stripe | null = null;
    const stripe = new Proxy({} as Stripe, {
      get(_target, prop) {
        if (!_stripe) {
          assertStripeReady();
          _stripe = bindStripeToAccount(
            new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { apiVersion: "2025-08-27.basil" }),
            connect.accountId!,
          );
        }
        return Reflect.get(_stripe as object, prop);
      },
    });

    // ── A DRAFT THAT IS BEING CHARGED IS NO LONGER A DRAFT ──
    //
    // Only a draft can be deleted (see the delete action), because a draft is
    // the one kind of invoice that has never asked anybody for money. A charge
    // breaks that without leaving a trace on the row: a Checkout session stays
    // payable for up to 24 hours, and an ACH debit answers "processing" and
    // books nothing for days. Throughout, the invoice reads draft, amount_paid
    // 0, no payments row. Deleted in that window, the money settles against an
    // invoice that no longer exists and the webhook has nothing to credit. So a
    // draft is issued (moved to sent, as finalize does) before any Stripe
    // object that can move its money is created, and it goes back to draft only
    // when the attempt provably moved nothing.
    const releaseIssuedDrafts = async (issued: Array<{ id: string; updated_at: string }>) => {
      for (const row of issued) {
        // updated_at is set by touch_updated_at on every write, so matching it
        // releases only a row nobody has touched since it was issued. A
        // concurrent Send, a recorded payment or an edit makes this match
        // nothing, and the invoice stays sent.
        const { error: releaseErr } = await supabase
          .from("invoices")
          .update({ status: "draft" })
          .eq("id", row.id)
          .eq("company_id", companyId)
          .eq("status", "sent")
          .eq("amount_paid", 0)
          .eq("updated_at", row.updated_at);
        if (releaseErr) {
          // Not thrown: the caller is already reporting the failed charge, and
          // an invoice left sent is only harder to delete, never lost money.
          console.error("[manage-invoices] a declined charge's draft could not be put back; it stays sent", {
            companyId,
            invoiceId: row.id,
            error: releaseErr,
          });
        }
      }
    };

    // Takes the drafts as they were priced, not just their ids: see the amount
    // check at the end.
    const issueDraftsForCharge = async (
      drafts: Array<{ id: string; amount_due: number | null; amount_paid: number | null }>,
    ): Promise<Array<{ id: string; updated_at: string }>> => {
      const draftIds = [...new Set(drafts.map((d) => d.id))];
      if (draftIds.length === 0) return [];
      // A tenant that cannot take card payments is refused with its drafts
      // untouched, not one line later with them already issued.
      assertStripeReady();
      const { data: issuedRows, error: issueErr } = await supabase
        .from("invoices")
        .update({ status: "sent", issued_at: new Date().toISOString() })
        .in("id", draftIds)
        .eq("company_id", companyId)
        .eq("status", "draft")
        .select("id, updated_at, amount_due, amount_paid");
      if (issueErr) {
        console.error("[manage-invoices] could not issue a draft before charging it", { companyId, draftIds, error: issueErr });
        throw new Error("Could not mark the draft invoice as issued; no payment was attempted");
      }
      const issued = (issuedRows ?? []) as Array<{
        id: string;
        updated_at: string;
        amount_due: number | null;
        amount_paid: number | null;
      }>;
      if (issued.length < draftIds.length) {
        // A row that is still here but was not ours to issue was moved past
        // draft by someone else, so it is just as undeletable. A row that is
        // gone was deleted between the read and now, and must not be charged.
        const { data: present, error: presentErr } = await supabase
          .from("invoices")
          .select("id")
          .in("id", draftIds)
          .eq("company_id", companyId);
        if (presentErr) {
          console.error("[manage-invoices] could not confirm the charged invoices still exist", { companyId, draftIds, error: presentErr });
          await releaseIssuedDrafts(issued);
          throw new Error("Could not confirm the invoices in this payment still exist; no payment was attempted");
        }
        if ((present ?? []).length < draftIds.length) {
          await releaseIssuedDrafts(issued);
          throw new Error(
            "An invoice in this payment was deleted while the payment was being prepared, so no payment was attempted. Reload and try again.",
          );
        }
      }
      // The caller priced the charge from a read taken before this write, and
      // an edit saved in between passed update's compare-and-set, because
      // nothing had touched updated_at yet. The amounts this write returned are
      // the invoice as it was issued, so a difference from the priced ones
      // means the charge would take a stale total. An edit after this write is
      // refused by update's draft guard.
      const cents = (n: number | null | undefined) => Math.round(Number(n) || 0);
      const edited = issued.some((row) => {
        const priced = drafts.find((d) => d.id === row.id);
        return !priced || cents(priced.amount_due) !== cents(row.amount_due) ||
          cents(priced.amount_paid) !== cents(row.amount_paid);
      });
      if (edited) {
        console.warn("[manage-invoices] a draft was edited between pricing and issuing its charge; nothing charged", {
          companyId,
          draftIds,
        });
        await releaseIssuedDrafts(issued);
        throw new Error(
          "An invoice in this payment was edited while the payment was being prepared, so no payment was attempted. Reload and try again.",
        );
      }
      return issued;
    };

    // ── ONE MONTHLY PRICE PER PROPERTY AND AMOUNT ──
    //
    // create_subscription and create_subscription_link used to create a new
    // Product and Price on every call, so each invite or retry left another
    // identical "Monthly Pool Service" Product in the connected account. The
    // Price is found by a lookup key naming the property and the amount now,
    // and reused only when Checkout would accept it: the price active and its
    // product active. Otherwise a fresh one is created and transfer_lookup_key
    // moves the key onto it in the same call, away from a price or product that
    // was archived, so there is no retry loop. The Product keeps the name
    // customers see today; metadata.lookup_key is what tells these apart from
    // the older duplicates, which may be archived without breaking anything.
    const monthlyServicePriceId = async (args: { locationId: string; amountCents: number; label: string }): Promise<string> => {
      const lookupKey = monthlyServiceLookupKey(args.locationId, args.amountCents);
      const existing = await stripe.prices.list({
        lookup_keys: [lookupKey],
        active: true,
        expand: ["data.product"],
        limit: 10,
      });
      const reusable = reusableMonthlyPrice(existing.data, args.amountCents);
      if (reusable) return reusable;

      const created = await stripe.prices.create({
        unit_amount: args.amountCents,
        currency: "usd",
        recurring: { interval: "month" },
        lookup_key: lookupKey,
        transfer_lookup_key: true,
        product_data: {
          name: `Monthly Pool Service - ${args.label}`,
          metadata: { location_id: args.locationId, lookup_key: lookupKey },
        },
      });
      return created.id;
    };

    // ── WHICH INVOICE A STRIPE CHARGE PAID ──
    //
    // Basil removed Charge.invoice (IP-17). A payment made on a Stripe-hosted
    // invoice is found through Stripe's invoice payments instead, by the payment
    // intent that settled it. A Stripe error is not handled here, so its one
    // caller, crmInvoiceForCharge, decides what a failed lookup means.
    // refund_charge never asks: a payments row with no invoice_id is unlinked on
    // purpose.
    const stripeInvoiceIdForPaymentIntent = async (paymentIntentId: string | null): Promise<string | null> => {
      if (!paymentIntentId) return null;
      const { data } = await stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: paymentIntentId },
        limit: 1,
      });
      const invoice = (data as Array<{ invoice?: string | { id?: string } | null }>)[0]?.invoice;
      return typeof invoice === "string" ? invoice : invoice?.id ?? null;
    };

    // The CRM invoice a charge paid, for the transaction page. This tenant's
    // payments ledger answers first (_shared/charge-invoice-link.ts), and only a
    // charge the ledger has no row for is looked up at Stripe. Best effort, like
    // the page's other lookups: a failure is logged and the charge is shown with
    // no invoice.
    const crmInvoiceForCharge = async (charge: {
      id: string;
      payment_intent: string | { id: string } | null;
    }): Promise<{ id: string; invoice_number: string | number | null } | null> => {
      const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id ?? null;

      // payments_stripe_charge_uk allows at most one row per charge.
      const { data: byCharge, error: byChargeErr } = await supabase
        .from("payments")
        .select("invoice_id")
        .eq("company_id", companyId)
        .eq("stripe_charge_id", charge.id);
      if (byChargeErr) {
        console.error("[manage-invoices] charge ledger lookup failed; shown with no invoice", {
          companyId,
          chargeId: charge.id,
          error: byChargeErr,
        });
        return null;
      }
      let link = ledgerInvoiceForCharge(byCharge ?? []);

      if (!link.decided && pi) {
        // Older rows recorded the payment intent rather than the charge.
        const { data: byIntent, error: byIntentErr } = await supabase
          .from("payments")
          .select("invoice_id")
          .eq("company_id", companyId)
          .eq("stripe_payment_intent_id", pi);
        if (byIntentErr) {
          console.error("[manage-invoices] payment intent ledger lookup failed; shown with no invoice", {
            companyId,
            chargeId: charge.id,
            error: byIntentErr,
          });
          return null;
        }
        link = ledgerInvoiceForCharge(byIntent ?? []);
      }

      let invoiceId = link.invoiceId;
      if (!link.decided) {
        // No ledger row at all: a payment on a Stripe-hosted invoice that was
        // never recorded here as a payment.
        let stripeInvoiceId: string | null;
        try {
          stripeInvoiceId = await stripeInvoiceIdForPaymentIntent(pi);
        } catch (e) {
          console.error("[manage-invoices] Stripe invoice lookup for a charge failed; shown with no invoice", {
            companyId,
            chargeId: charge.id,
            error: describeError(e),
          });
          return null;
        }
        if (!stripeInvoiceId) return null;
        const { data: byStripe, error: byStripeErr } = await supabase
          .from("invoices")
          .select("id")
          .eq("company_id", companyId)
          .eq("stripe_invoice_id", stripeInvoiceId)
          .maybeSingle();
        if (byStripeErr) {
          console.error("[manage-invoices] invoice lookup by Stripe invoice failed; shown with no invoice", {
            companyId,
            chargeId: charge.id,
            error: byStripeErr,
          });
          return null;
        }
        invoiceId = byStripe?.id ?? null;
      }
      if (!invoiceId) return null;

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, invoice_number")
        .eq("id", invoiceId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (invErr) {
        console.error("[manage-invoices] linked invoice lookup failed; shown with no invoice", {
          companyId,
          chargeId: charge.id,
          error: invErr,
        });
        return null;
      }
      return inv ? { id: inv.id, invoice_number: inv.invoice_number ?? null } : null;
    };

    // Whether invoices has internal_notes and contract_text yet. They arrive
    // with a HELD migration (20260917090000), and create and update must work
    // on either side of it; see _shared/invoice-notes.ts. 42703 is "column does
    // not exist". Any other failure is thrown: guessing "absent" would refuse a
    // note that could be saved, and guessing "present" would fail the write.
    const invoiceNoteColumnsExist = async (): Promise<boolean> => {
      const { error: probeErr } = await supabase.from("invoices").select("internal_notes, contract_text").limit(0);
      if (!probeErr) return true;
      if (probeErr.code === "42703") return false;
      console.error("[manage-invoices] could not check for the invoice note columns", { companyId, error: probeErr });
      throw probeErr;
    };

    // ── CREATE INVOICE ──
    if (action === "create") {
      const {
        customer_id,
        location_id,
        job_id,
        line_items,
        due_date,
        description,
        notes,
        internal_notes,
        contract_text,
        draft_only,
        accept_card = true,
        accept_ach = true,
      } = body;
      if (!customer_id || !line_items?.length) throw new Error("customer_id and line_items required");

      // Every line is judged before Stripe or the database sees any of it, and
      // the rows and total written below are the ones judged. The total used to
      // be summed from the raw request, and a line the database then refused
      // left an invoice with that total and no lines (IP-15).
      const lineCheck = checkInvoiceLines(line_items);
      if (lineCheck.ok === false) {
        return new Response(JSON.stringify({ error: lineCheck.message, code: "invalid_line_items" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const totalAmount = lineCheck.totalCents;

      // The job an invoice bills must be this company's and not in the trash,
      // judged before Stripe or the database is touched. Only Create Invoice
      // refused a trashed job, so a direct call, or the form left open while
      // someone trashed the job, billed deleted work (XC-30). A job that is not
      // this company's is answered as not found; it used to fail the insert
      // only after the Stripe invoice had been made.
      if (job_id) {
        const { data: job, error: jobErr } = await supabase
          .from("jobs")
          /* soft-delete-ok: reads deleted_at on purpose, to refuse a trashed job by name rather than as not found */
          .select("id, deleted_at")
          .eq("id", job_id)
          .eq("company_id", companyId)
          .maybeSingle();
        if (jobErr) {
          console.error("[manage-invoices] create: could not read the job being invoiced; nothing was created", {
            companyId,
            jobId: job_id,
            error: jobErr,
          });
          throw new Error("Could not check the job this invoice is for, so nothing was created. Try again.");
        }
        if (!job) {
          return new Response(
            JSON.stringify({ error: "The job this invoice is for was not found, so nothing was created.", code: "job_not_found" }),
            { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
        if (job.deleted_at) {
          return new Response(
            JSON.stringify({ error: "This job is in the trash. Restore it before invoicing it.", code: "job_in_trash" }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      }

      // IP-14, IP-18. notes is the customer's message; the office's internal
      // notes and the invoice's own contract have their own columns. Decided
      // before any Stripe object exists, so a refusal leaves nothing behind.
      const noteColumns = internal_notes !== undefined || contract_text !== undefined
        ? await invoiceNoteColumnsExist()
        : false;
      const notePlan = invoiceNoteColumnsPlan({
        internalNotes: internal_notes,
        contractText: contract_text,
        columnsExist: noteColumns,
      });
      if (notePlan.kind === "refuse") {
        return new Response(JSON.stringify({ error: notePlan.error, code: notePlan.code }), {
          status: notePlan.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let stripeCustomerId: string | null = null;
      let stripeInvoiceId: string | null = null;

      // Map our toggles to Stripe's payment_method_types. If both are off
      // we leave it undefined so Stripe falls back to account defaults
      // rather than rejecting the invoice with an empty array.
      const paymentMethodTypes: string[] = [];
      if (accept_card) paymentMethodTypes.push("card");
      if (accept_ach) paymentMethodTypes.push("us_bank_account");

      // A draft skips the customers lookup below, so check the caller-supplied
      // customer_id against the tenant here instead.
      if (draft_only) {
        await assertRowInTenant(caller, "customers", customer_id);
      }

      // Only touch Stripe when NOT saving as a draft. Drafts live in our DB
      // only — this lets us save invoices for customers without an email,
      // and Stripe is created lazily when the invoice is actually sent.
      if (!draft_only) {
        const { data: customer, error: customerErr } = await supabase
          .from("customers")
          .select("name, email")
          .eq("id", customer_id)
          .eq("company_id", companyId)
          .single();
        if (customerErr && customerErr.code !== "PGRST116") {
          console.error("[manage-invoices] Could not read this customer; invoice not sent", { companyId, error: customerErr });
          throw new Error("Could not read this customer; invoice not sent");
        }
        if (!customer) throw new Error("Customer not found");

        if (customer.email) {
          const existing = await stripe.customers.list({ email: customer.email, limit: 1 });
          stripeCustomerId = existing.data.length > 0
            ? existing.data[0].id
            : (await stripe.customers.create({ name: customer.name, email: customer.email })).id;
        } else {
          stripeCustomerId = (await stripe.customers.create({ name: customer.name })).id;
        }

        const stripeInvoice = await stripe.invoices.create({
          customer: stripeCustomerId,
          collection_method: "send_invoice",
          days_until_due: due_date ? Math.max(1, Math.ceil((new Date(due_date).getTime() - Date.now()) / 86400000)) : 30,
          description: description || undefined,
          payment_settings: {
            payment_method_types: paymentMethodTypes.length > 0 ? paymentMethodTypes : undefined,
          },
        });
        stripeInvoiceId = stripeInvoice.id;

        for (const li of lineCheck.rows) {
          await stripe.invoiceItems.create({
            customer: stripeCustomerId,
            invoice: stripeInvoiceId,
            description: li.description,
            amount: li.amount,
            currency: "usd",
          });
        }
      }

      // Save to our database
      const { data: invoice, error: insertError } = await supabase
        .from("invoices")
        .insert({
          company_id: companyId,
          customer_id,
          // property_id, not location_id. The invoices table has never had a
          // location_id column in this project, so every create through this
          // endpoint failed with 42703 -- and the error handler flattened it to
          // "[object Object]", which is why it read as a mystery 500 rather
          // than a missing column.
          property_id: location_id || null,
          job_id: job_id || null,
          stripe_invoice_id: stripeInvoiceId,
          stripe_customer_id: stripeCustomerId,
          status: "draft",
          amount_due: totalAmount,
          currency: "usd",
          due_date: due_date || null,
          description: description || null,
          notes: notes || null,
          created_by: userId,
          // partner_company_id / rev_share_* are not written. Those columns do
          // not exist here, and neither does the partner_companies table they
          // reference -- the whole partner revenue-share subsystem came across
          // from the copied app as code without schema. Sending them made every
          // invoice insert fail. Restoring the feature means creating those
          // tables first; until then this must not reference them.
          accept_card,
          accept_ach,
          ...notePlan.columns,
        })
        .select()
        .single();
      if (insertError) throw insertError;

      // Save line items. The result used to be ignored, so a refused line left
      // the invoice just written with a total and nothing under it, the job
      // marked invoiced, and the office told it saved.
      const lineItemRows = lineCheck.rows.map((li) => ({
        company_id: companyId,
        invoice_id: invoice.id,
        description: li.description,
        quantity: li.quantity,
        unit_amount: li.unit_amount,
        amount: li.amount,
      }));
      const { error: lineItemsErr } = await supabase.from("invoice_line_items").insert(lineItemRows);
      if (lineItemsErr) {
        console.error("[manage-invoices] create: line items were refused; taking the new invoice back out", {
          companyId,
          invoiceId: invoice.id,
          error: lineItemsErr,
        });
        // The row this call wrote a moment ago, and only while it is still that
        // row: a draft with nothing paid. Anything else means another writer
        // has already acted on it, and it is left for the office to see.
        const { error: undoErr } = await supabase
          .from("invoices")
          .delete()
          .eq("id", invoice.id)
          .eq("company_id", companyId)
          .eq("status", "draft")
          .eq("amount_paid", 0);
        if (undoErr) {
          console.error("[manage-invoices] create: the invoice whose line items were refused could not be removed", {
            companyId,
            invoiceId: invoice.id,
            error: undoErr,
          });
        }
        if (stripeInvoiceId) {
          try {
            await stripe.invoices.del(stripeInvoiceId);
          } catch (delErr) {
            console.error("[manage-invoices] create: the Stripe draft of a refused invoice could not be deleted", {
              companyId,
              stripeInvoiceId,
              error: describeError(delErr),
            });
          }
        }
        throw new Error("Could not save the invoice's line items, so the invoice was not created.");
      }

      // Advance the source job to "invoiced".
      //
      // Nothing did this before, so a job that had been billed stayed at
      // "complete" forever -- it kept showing up in the uninvoiced list, and
      // the obvious way to clear it is to invoice it again. The job_status enum
      // has had an `invoiced` value the whole time with nothing ever setting it.
      //
      // Scoped by company_id as well as id: this client is service-role, so RLS
      // does not apply and the tenant predicate has to be explicit.
      // Non-fatal -- the invoice is already created, and failing the whole call
      // here would leave the caller retrying and duplicating it.
      if (job_id) {
        const { error: jobStatusError } = await supabase
          .from("jobs")
          .update({ status: "invoiced" })
          .eq("id", job_id)
          .eq("company_id", companyId)
          // Do not advance a job the operator has trashed. A zero-row UPDATE is
          // a success in Postgres, so this stays silent by design: the invoice
          // is already written and the caller must not be made to retry. A
          // trashed job is refused above, before anything is written; this only
          // covers a job trashed in the moments since.
          .is("deleted_at", null);
        if (jobStatusError) {
          console.error("[manage-invoices] invoice created but job not marked invoiced", {
            job_id,
            error: jobStatusError,
          });
        }
      }

      // note_columns tells the page whether internal notes and the contract
      // could be stored, so it can say so when they could not.
      return new Response(JSON.stringify({ invoice, note_columns: noteColumns }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── FINALIZE (SEND) INVOICE ──
    if (action === "finalize") {
      const { invoice_id } = body;
      // InvoiceDetail's Mark as: Sent records that the office delivered the
      // invoice itself, and tells the office no email was sent, so Stripe must
      // not email it either (IP-38). The other callers of finalize (Save and
      // Send, and the Send buttons on the invoice list and the customer's
      // billing tab) mean send, and keep having Stripe email the hosted invoice.
      const markOnly = body.mark_only === true;
      // status and amount_due are read so an invoice that has already gone out
      // is left alone, and so a Stripe twin's total can be compared with the
      // invoice's own before it is finalized. amount_paid is read so the write
      // below can merge Stripe's figure with the local ledger instead of
      // overwriting it.
      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, status, amount_due, amount_paid")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; finalize not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; finalize not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      // Only a draft is sent. Anything else has already gone out, or been paid,
      // voided or written off, and this wrote 'sent' over all of them. A retry
      // or a double press lands here, so it answers success without a write.
      if (inv.status !== "draft") {
        return new Response(JSON.stringify({ success: true, already_sent: true, status: inv.status }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (!inv.stripe_invoice_id) {
        // No Stripe invoice — just mark as sent locally, from draft only, and
        // say so when it did not land rather than reporting a send. emailed
        // tells the screens that nobody was contacted, so they can say so (IP-24).
        const { error: markErr } = await supabase
          .from("invoices")
          .update({ status: "sent", issued_at: new Date().toISOString() })
          .eq("id", invoice_id)
          .eq("company_id", companyId)
          .eq("status", "draft");
        if (markErr) {
          console.error("[manage-invoices] finalize: could not mark the invoice sent", { companyId, invoiceId: invoice_id, error: markErr });
          throw new Error("Could not mark the invoice as sent");
        }
        return new Response(JSON.stringify({ success: true, emailed: false }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Handle repeated/concurrent send attempts safely (idempotent behavior)
      let stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);

      // A twin Stripe voided or marked uncollectible cannot be sent, and
      // marking the invoice sent over it would leave the two disagreeing about
      // whether anything is owed. Sync brings that status here instead.
      if (stripeInv.status === "void" || stripeInv.status === "uncollectible") {
        console.warn("[manage-invoices] finalize: the Stripe copy is closed; not sent", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status,
        });
        return new Response(
          JSON.stringify({
            error:
              "The Stripe copy of this invoice is voided or marked uncollectible in Stripe, so it was not sent. Sync it to bring that status here.",
            code: "stripe_closed",
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      // An open twin under a local draft was issued at its own total, by a
      // legacy edit or by a finalize whose write here failed. Sending it would
      // have Stripe email the customer a hosted page for a different amount,
      // and a finalized Stripe invoice cannot take new lines, so the only fix
      // is a corrected invoice.
      if (stripeInv.status === "open" && !stripeTwinTotalsAgree(stripeInv.amount_due, inv.amount_due)) {
        console.warn("[manage-invoices] finalize: Stripe open invoice total differs from the invoice; not sent", {
          companyId,
          invoiceId: invoice_id,
          stripeAmountDue: stripeInv.amount_due,
          amountDue: inv.amount_due,
        });
        return new Response(
          JSON.stringify({
            error:
              "The Stripe copy of this invoice was already issued with a different total, so it was not sent. Void this invoice and create a corrected one.",
            code: "stripe_out_of_sync",
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      if (stripeInv.status === "draft") {
        // Stripe's copy of the lines is best-effort (update logs and carries on
        // when its Stripe sync fails), so a draft twin can hold an old total.
        // Finalizing it would have Stripe email the customer a hosted page at
        // that amount, and this used to copy that amount over the invoice's own.
        if (!stripeTwinTotalsAgree(stripeInv.amount_due, inv.amount_due)) {
          console.warn("[manage-invoices] finalize: Stripe draft total differs from the invoice; not sent", {
            companyId,
            invoiceId: invoice_id,
            stripeAmountDue: stripeInv.amount_due,
            amountDue: inv.amount_due,
          });
          return new Response(
            JSON.stringify({
              error:
                "The Stripe copy of this invoice has a different total from the invoice, so it was not sent. Save the invoice again to update Stripe, then send it.",
              code: "stripe_out_of_sync",
            }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
        try {
          // auto_advance off for Mark as Sent, as send_portal_email does, so
          // Stripe neither emails the finalized invoice now nor on its own
          // schedule later.
          stripeInv = await stripe.invoices.finalizeInvoice(
            inv.stripe_invoice_id,
            markOnly ? { auto_advance: false } : undefined,
          );
        } catch (finalizeError) {
          const finalizeMsg = finalizeError instanceof Error ? finalizeError.message : String(finalizeError);
          if (
            finalizeMsg.toLowerCase().includes("already finalized") ||
            finalizeMsg.toLowerCase().includes("non-draft") ||
            finalizeMsg.toLowerCase().includes("re-finalize")
          ) {
            // Another request finalized it first; continue with current status
            stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);
          } else {
            throw finalizeError;
          }
        }
      }

      // Stripe's send emails the customer the hosted invoice, so Mark as Sent
      // skips it. emailed goes back in the response so a caller can say which
      // one happened, and the screens never say nobody was contacted when
      // Stripe emailed them (IP-24). "already" means an earlier call emailed them.
      let emailed = false;
      if (stripeInv.status === "open" && !markOnly) {
        try {
          await stripe.invoices.sendInvoice(inv.stripe_invoice_id);
          emailed = true;
        } catch (sendError) {
          const sendMsg = sendError instanceof Error ? sendError.message : String(sendError);
          // Ignore duplicate-send errors so the endpoint remains idempotent
          if (!sendMsg.toLowerCase().includes("already")) {
            throw sendError;
          }
          emailed = true;
        }
      }

      // The status follows the money, by the rule Sync uses
      // (_shared/invoice-sync.ts). This wrote paid whenever Stripe said paid,
      // but Stripe marks a twin paid when a customer credit balance covers it,
      // with nothing collected, and the invoice here then read paid with $0
      // recorded against its total. It is sent now; a $0 invoice is still paid.
      // amount_due is not written: the invoice's own total is the one the
      // office saved, and the twin was just checked against it.
      const merge = mergeStripeInvoiceSync(
        { status: "draft", amount_due: inv.amount_due, amount_paid: inv.amount_paid },
        {
          status: stripeInv.status,
          amount_due: stripeInv.amount_due,
          amount_paid: stripeInv.amount_paid,
          paid_at_unix: stripeInv.status_transitions?.paid_at ?? null,
        },
      );
      const issuedStatus = merge.patch.status;
      if (issuedStatus !== "sent" && issuedStatus !== "partial" && issuedStatus !== "paid") {
        // Stripe left the twin a draft, or closed it, between the checks above
        // and now. Nothing here says the invoice went out.
        console.warn("[manage-invoices] finalize: Stripe did not issue the invoice; not marked sent", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status,
          mergedStatus: issuedStatus ?? null,
        });
        return new Response(
          JSON.stringify({
            error: merge.message ?? "Stripe did not issue this invoice, so it was not marked sent. Sync it.",
            code: "stripe_status",
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      // From draft only, so a payment or another send that got here first is
      // kept. amount_paid is the merge's floor, as in sync, because the row may
      // already carry a counter payment Stripe never saw.
      const { error: markErr } = await supabase
        .from("invoices")
        .update({
          status: issuedStatus,
          issued_at: new Date().toISOString(),
          amount_paid: merge.patch.amount_paid,
          paid_at: merge.patch.paid_at,
        })
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .eq("status", "draft");
      if (markErr) {
        console.error("[manage-invoices] finalize: sent at Stripe but not marked sent here", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status,
          error: markErr,
        });
        throw new Error("Could not mark the invoice as sent");
      }

      return new Response(JSON.stringify({ success: true, emailed }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SEND PORTAL EMAIL ──
    // Sends OUR branded transactional email containing the client-portal pay
    // link. Nothing about the invoice changes until that email is out: then a
    // draft is marked sent, and only then is its Stripe twin finalized, when
    // that is safe. See _shared/invoice-send.ts (IP-13).
    if (action === "send_portal_email") {
      const { invoice_id } = body;
      if (!invoice_id) throw new Error("invoice_id required");

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, status, stripe_invoice_id, customer_id, invoice_number, amount_due, amount_paid, due_date")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; send not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; send not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      // Emailing never re-issues an invoice. This wrote 'sent' over whatever the
      // invoice was, so emailing a part-paid, paid, written-off or voided
      // invoice put it back to sent. A void, written-off or refunded invoice is
      // refused here, before any Stripe call or token, because its link would
      // offer nothing to pay.
      const sendDecision = invoiceSendDecision(inv);
      if (sendDecision.kind === "refuse") {
        return new Response(JSON.stringify({ error: sendDecision.message, code: sendDecision.code }), {
          status: 409,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // The Stripe twin is only held back here: auto_advance off, so Stripe
      // neither finalizes nor emails it on its own schedule. It used to be
      // finalized right here, so any failure below (no customer email, no
      // token, a failed send) left a draft invoice with an OPEN twin, and
      // process-automations mails that twin's hosted page as the reminder pay
      // link, at whatever total Stripe last had.
      let twin: Stripe.Invoice | null = null;
      if (inv.stripe_invoice_id) {
        try {
          twin = await stripe.invoices.retrieve(inv.stripe_invoice_id);
        } catch (twinErr) {
          // A twin deleted at Stripe has no hosted page, so the portal link in
          // this email is the only way to pay and it still goes out. Any other
          // failure stops the send here, before anything has changed.
          if (!isStripeResourceMissing(twinErr)) throw twinErr;
          console.warn("[manage-invoices] send_portal_email: the Stripe copy no longer exists; sending without it", {
            companyId,
            invoiceId: invoice_id,
          });
        }
        if (twin && twin.status === "draft") {
          await stripe.invoices.update(inv.stripe_invoice_id, { auto_advance: false });
        }
      }

      // Customer + company
      const { data: customer, error: customerErr } = await supabase
        .from("customers")
        .select("name, email, business_name")
        .eq("id", inv.customer_id)
        .eq("company_id", companyId)
        .single();
      if (customerErr && customerErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this customer; send not attempted", { companyId, error: customerErr });
        throw new Error("Could not read this customer; send not attempted");
      }
      if (!customer?.email) throw new Error("Customer has no email");

      const { data: company, error: companyErr } = await supabase
        .from("company_settings")
        .select("company_name, email")
        .eq("company_id", companyId)
        .limit(1)
        .maybeSingle();
      if (companyErr) {
        console.error("[manage-invoices] company_settings lookup failed; the email goes out without company details", { companyId, error: companyErr });
      }

      // Mint or fetch the portal token for this customer
      let token: string;
      const { data: existing, error: existingErr } = await supabase
        .from("client_portal_tokens")
        .select("token, revoked, revoked_at, expires_at")
        .eq("customer_id", inv.customer_id)
        .eq("company_id", companyId)
        .maybeSingle();
      // See send-quote-email: (company_id, customer_id) is unique since
      // 20260831192410, so a duplicate token is impossible. Refusing on a read
      // error stays so a transient failure surfaces instead of minting on a guess.
      if (existingErr) {
        console.error("[manage-invoices] portal token lookup failed", { companyId, customerId: inv.customer_id, error: existingErr });
        throw new Error("Could not read the client's portal token");
      }
      // A null expiry used to read as PERMANENTLY valid here and be reused
      // forever. It now counts as dead, and we mint a fresh, dated token.
      const stillValid = portalTokenIsLive(existing);
      if (stillValid) {
        token = existing!.token;
      } else {
        token = newPortalToken();
        // Both branches state the expiry. The INSERT omitted it, so the column
        // defaulted to NULL and the invoice link mailed to a homeowner worked
        // forever. The database now defaults and caps it at 90 days.
        //
        // The error was also discarded on both writes — the only one of the
        // three mint sites where it still was. A failed write left `token`
        // holding a string that exists nowhere in the database, and the invoice
        // email went out anyway carrying a link to a row that was never
        // written. The customer clicks through to "Invalid or expired link" and
        // is the only person who ever finds out.
        const { error: mintErr } = existing
          ? await supabase
            .from("client_portal_tokens")
            .update({ token, revoked: false, revoked_at: null, expires_at: portalTokenExpiry() })
            .eq("customer_id", inv.customer_id)
            .eq("company_id", companyId)
          : await supabase.from("client_portal_tokens").insert({
            company_id: companyId,
            customer_id: inv.customer_id,
            token,
            expires_at: portalTokenExpiry(),
          });
        if (mintErr) {
          console.error("[manage-invoices] portal token write failed; nothing sent", {
            companyId, customerId: inv.customer_id, error: mintErr,
          });
          throw new Error("Could not issue the customer's portal link; the invoice was not sent");
        }
      }

      // Build portal URL — origin sent by client
      // appUrl(), never the request. This was `body.origin || Origin header || ""`,
      // and the link it builds carries the customer's 90-day portal token -- the
      // entire authentication for their invoices and card/ACH payment surface.
      // An office user could post {origin: "https://anything"} and the platform's
      // own branded email delivered that credential to a host we do not control;
      // a caller with no Origin header mailed a relative, dead link and the
      // invoice still flipped to sent. The product has exactly one origin.
      const origin = appUrl();
      const portalUrl = `${origin}/portal/${token}?invoice=${inv.id}`;

      const firstName = (customer.business_name || customer.name || "").split(" ")[0] || "there";
      const amountDue = Math.max(0, (inv.amount_due || 0) - (inv.amount_paid || 0));
      const amountFormatted = `$${(amountDue / 100).toFixed(2)}`;
      const dueDateFormatted = inv.due_date
        ? new Date(inv.due_date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
        : null;

      // Send via internal transactional pipeline.
      //
      // THE BEARER. This used to forward the END USER's `authHeader` with an
      // anon/publishable key as `apikey`. send-transactional-email accepts only
      // a service-role bearer or the shared secret, so a user JWT (role
      // `authenticated`) 401s there — and `functions.invoke` reports that as one
      // opaque FunctionsHttpError, which is why nobody could see it. An
      // office-user's token also proves nothing to the email function; it cannot
      // read `profiles` from a JWT it does not validate.
      //
      // Letting the service-role client set the header was the SECOND bug, and
      // this function only escaped it by accident: it imports supabase-js pinned
      // at 2.57.2, which predates `omitApiKeyAsBearer` and still falls back to
      // the API key as the Bearer. Every caller on the unpinned `@2` specifier
      // resolved to 2.112.4, which does not, and sent no Authorization header at
      // all. This call site was the control that proved the diagnosis — and it
      // was one `npm:@supabase/supabase-js@2` away from breaking too.
      // invokeFunction sets the header explicitly on a raw fetch, so the pin is
      // no longer what is holding this up, and it returns the callee's real
      // status and body rather than one opaque FunctionsHttpError.
      //
      // A hardcoded anon-JWT fallback used to sit here. It belonged to a
      // DIFFERENT company's Supabase project -- a leftover from the app this
      // one was copied from -- so if every env lookup missed, this function
      // would silently authenticate against someone else's backend. Missing
      // config is an error now: failing loudly beats failing into a foreign
      // project, and this codebase ships to customers.
      const sendRes = await invokeFunction(
        "send-transactional-email",
        {
          templateName: "invoice-portal-link",
          recipientEmail: customer.email,
          // The tenant this invoice belongs to, resolved by requireTenant off
          // `profiles` — never read from the request body. send-transactional-email
          // refuses a send with no tenant, because it cannot mint the
          // unsubscribe token without one.
          companyId,
          idempotencyKey: `portal-invoice-${invoice_id}-${Date.now()}`,
          templateData: {
            customer_first_name: firstName,
            invoice_number: inv.invoice_number || invoice_id.slice(0, 8),
            amount_due_formatted: amountFormatted,
            due_date_formatted: dueDateFormatted,
            portal_url: portalUrl,
            pay_url: portalUrl,
            company_name: company?.company_name || "",
            company_email: company?.email || "",
            message: body.custom_message || null,
            // The send dialog composes both. Neither reached the email before:
            // the office typed a subject and a note, saw "Invoice sent", and
            // the customer received the stock template.
            custom_subject: body.custom_subject || null,
          },
        },
        { label: `manage-invoices send_portal_email invoice=${invoice_id}` },
      );
      if (!sendRes.ok) {
        console.error("[send_portal_email] send failed", {
          status: sendRes.status,
          error: sendRes.error,
        });
        // Nothing has changed yet: the invoice keeps its status and a Stripe
        // twin is still a draft, so the office can simply try again.
        throw new Error("Could not send email");
      }

      // The email is out. From here nothing throws: a failure is logged and
      // reported alongside the success, because the customer has the link.
      const warnings: string[] = [];
      let statusUpdated = false;
      if (sendDecision.markSent) {
        // From draft only, so a charge or another send that moved the invoice
        // on while this email was going out is never written over. The row
        // comes back with its amounts, so the twin below is compared with the
        // invoice as it was marked, not as it was read before the email.
        const { data: marked, error: markErr } = await supabase
          .from("invoices")
          .update({ status: "sent", issued_at: new Date().toISOString() })
          .eq("id", invoice_id)
          .eq("company_id", companyId)
          .eq("status", "draft")
          .select("id, amount_due, amount_paid");
        if (markErr) {
          console.error("[manage-invoices] send_portal_email: emailed but not marked sent", {
            companyId,
            invoiceId: invoice_id,
            error: markErr,
          });
          warnings.push("The email was sent, but the invoice could not be marked as sent. Mark it as sent from the invoice.");
        } else if (!marked || marked.length === 0) {
          console.warn("[manage-invoices] send_portal_email: the invoice left draft before this send could mark it", {
            companyId,
            invoiceId: invoice_id,
          });
        }
        const markedRow = !markErr && marked?.length === 1 ? marked[0] : null;
        statusUpdated = markedRow !== null;

        // Finalized last, and only by the send that moved the invoice off
        // draft, with nothing paid and the same total, so Stripe's hosted page
        // never bills a different amount from the invoice. A resend never gets
        // here: a sent invoice whose twin is still a draft may have a debit or
        // a Checkout session in flight (see _shared/invoice-send.ts). The twin
        // is read again because an edit's Stripe sync or a payment can reach it
        // while the email goes out.
        if (twin && twin.status === "draft" && markedRow) {
          try {
            const current = await stripe.invoices.retrieve(inv.stripe_invoice_id);
            const finalize = stripeTwinFinalizeDecision({
              twinStatus: current.status,
              twinAmountDue: current.amount_due,
              markedByThisSend: true,
              localAmountDue: markedRow.amount_due,
              localAmountPaid: markedRow.amount_paid,
            });
            if (finalize.finalize) {
              await stripe.invoices.finalizeInvoice(inv.stripe_invoice_id, { auto_advance: false });
            } else {
              console.warn("[manage-invoices] send_portal_email: Stripe twin left as a draft", {
                companyId,
                invoiceId: invoice_id,
                reason: finalize.reason,
              });
            }
          } catch (finalizeErr) {
            console.error("[manage-invoices] send_portal_email: emailed, but the Stripe twin could not be finalized", {
              companyId,
              invoiceId: invoice_id,
              error: describeError(finalizeErr),
            });
          }
        } else if (twin && twin.status === "draft" && markErr) {
          console.warn("[manage-invoices] send_portal_email: Stripe twin left as a draft because the invoice was not marked sent", {
            companyId,
            invoiceId: invoice_id,
          });
        }
      }

      return new Response(
        JSON.stringify({
          success: true,
          portal_url: portalUrl,
          status_updated: statusUpdated,
          ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // ── SYNC STATUS from Stripe ──
    if (action === "sync") {
      const { invoice_id } = body;
      // Both amounts and the status are read because the merge below compares
      // the invoice's own ledger with Stripe's; updated_at is read so the write
      // lands only on the row that was merged. customer_id and invoice_number
      // are for the payments rows this books (XC-06).
      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, status, amount_due, amount_paid, updated_at, customer_id, invoice_number")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .maybeSingle();
      // inv.status is the value we fall back to when Stripe's status does not
      // map, so a failed read must not be flattened into "Invoice not found".
      if (invErr) {
        console.error("[manage-invoices] sync: invoice lookup failed", { companyId, invoiceId: invoice_id, error: invErr });
        throw new Error("Could not read this invoice; sync not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      if (!inv.stripe_invoice_id) {
        // No Stripe link, so nothing is read or written. synced: false tells the
        // screens to say so instead of "Status synced" (IP-39).
        return new Response(
          JSON.stringify({
            status: inv.status,
            synced: false,
            message: "This invoice is not linked to Stripe, so there is nothing to sync.",
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);

      // ── THE HOSTED INVOICE'S OWN PAYMENTS, AND THE REFUNDS RECORDED ON THEM (XC-06) ──
      //
      // Sync marked a hosted invoice paid from Stripe's figure and wrote no
      // payments row, so the payment could not be refunded in the app. It books
      // the rows now, and that makes a refund recordable, which Stripe's
      // Invoice.amount_paid never reflects. Pressing Sync right after a refund
      // would otherwise write the refunded money back as collected. The invoice
      // was read above, BEFORE this ledger read: both refund writers move the
      // ledger first, so this order cannot see a refunded invoice beside a ledger
      // that does not show the refund yet.
      let ledger: HostedInvoiceLedger = { planned: [], skipped: [], toInsert: [], refundedCents: 0, foreign: [] };
      if (stripeInv.amount_paid > 0) {
        try {
          ledger = await readHostedInvoiceLedger(supabase, stripe, {
            companyId,
            invoiceId: invoice_id,
            stripeInvoiceId: inv.stripe_invoice_id,
          });
        } catch (ledgerReadErr) {
          console.error("[manage-invoices] sync: could not read the hosted invoice's payments", {
            companyId,
            invoiceId: invoice_id,
            stripeInvoiceId: inv.stripe_invoice_id,
            error: ledgerReadErr instanceof Error ? ledgerReadErr.message : String(ledgerReadErr),
          });
          throw new Error("Could not read the payments on this Stripe invoice; sync not attempted");
        }
      }
      // Whether the money Stripe collected applies to this invoice at all, and
      // Stripe's amount_paid NET of the refunds recorded on its own payments
      // rows. Money on a void invoice is held (IP-01): it is booked below with
      // invoice_id null and never raises the invoice's figures.
      const settlement = hostedInvoiceSettlement({
        localStatus: inv.status,
        localPaidCents: Number(inv.amount_paid) || 0,
        amountDueCents: stripeInv.amount_due,
        stripePaidCents: stripeInv.amount_paid || 0,
        stripeSaysPaid: stripeInv.status === "paid",
        refundedCents: ledger.refundedCents,
      });

      // The invoice here is the ledger. Stripe can add money it collected and
      // move a status forward where the two agree; it cannot take away a card
      // fee, a counter payment, a write-off or a refund recorded here, all of
      // which this used to overwrite. See _shared/invoice-sync.ts (IP-16).
      // Stripe's collected figure goes in net of the refunds recorded on its own
      // rows, and as nothing when the money is held (XC-06), so Stripe's gross
      // is never the floor.
      const merge = mergeStripeInvoiceSync(inv, {
        status: stripeInv.status,
        amount_due: stripeInv.amount_due,
        amount_paid: settlement.kind === "apply" ? settlement.netStripeCents : 0,
        paid_at_unix: stripeInv.status_transitions?.paid_at ?? null,
        refunds_netted: true,
      });
      if (!merge.statusSynced) {
        console.warn("[manage-invoices] sync: status left unchanged", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status ?? null,
          localStatus: inv.status,
          message: merge.message,
        });
      }

      // updated_at is set by touch_updated_at on every write, so matching it
      // writes only over the invoice as it was merged. A refund, a counter
      // payment or the webhook landing between the read and this write makes it
      // match nothing, instead of the sync putting the older amounts back over it.
      const { data: synced, error: syncUpdateErr } = await supabase
        .from("invoices")
        // The patch's own keys, named so the schema audit checks them. A key
        // the merge left out is undefined here, and an undefined key is not
        // sent, so the column keeps its value.
        .update({
          amount_due: merge.patch.amount_due,
          amount_paid: merge.patch.amount_paid,
          status: merge.patch.status,
          paid_at: merge.patch.paid_at,
        })
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .eq("updated_at", inv.updated_at)
        .select("id");
      // An unchecked result here is how a 22P02 once stayed invisible: the
      // office saw "Synced" over an invoice whose amounts had not moved.
      if (syncUpdateErr) {
        console.error("[manage-invoices] sync: invoice update failed", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status ?? null,
          error: syncUpdateErr,
        });
        throw new Error("Could not save the synced invoice status or amounts");
      }
      if (!synced || synced.length === 0) {
        return new Response(
          JSON.stringify({
            error:
              "This invoice changed while it was syncing (a payment may have just been recorded), so nothing was written. Sync it again.",
            code: "changed",
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const messages: string[] = merge.message ? [merge.message] : [];

      // The payments rows, after the amounts are saved. A failure here does not
      // fail the sync, because the amounts are right; it is reported, and the
      // next Sync or the webhook books what is still missing.
      let ledgerSynced = true;
      try {
        if (settlement.kind === "hold") {
          // Money on a void invoice is held, as IP-01 holds it: booked with
          // invoice_id null and never applied. The webhook leaves the note on
          // the invoice; the office is told here in the response.
          if (ledger.planned.length > 0) {
            const notice = heldPaymentNotice({
              cents: ledger.planned.reduce((sum, r) => sum + r.net_cents, 0),
              invoiceStatus: settlement.invoiceStatus,
              origin: "Stripe-hosted invoice",
              invoiceNumber: inv.invoice_number,
              invoiceId: invoice_id,
              paidAtUnix: stripeInv.status_transitions?.paid_at ?? stripeInv.created,
            });
            messages.push(notice.officeReference);
            await bookHostedInvoicePayments(supabase, "manage-invoices", {
              companyId,
              invoiceId: null,
              customerId: inv.customer_id,
              rows: ledger.toInsert,
              notes: notice.ledgerNote,
            });
          }
        } else {
          await bookHostedInvoicePayments(supabase, "manage-invoices", {
            companyId,
            invoiceId: invoice_id,
            customerId: inv.customer_id,
            rows: ledger.toInsert,
            notes: "Paid on the Stripe-hosted invoice",
          });
        }
      } catch (bookErr) {
        ledgerSynced = false;
        console.error("[manage-invoices] sync: amounts saved but the hosted payments were NOT booked", {
          companyId,
          invoiceId: invoice_id,
          error: bookErr instanceof Error ? bookErr.message : String(bookErr),
        });
        messages.push("The payments on this Stripe invoice could not be added to Payments yet; press Sync again.");
      }

      return new Response(
        JSON.stringify({
          status: merge.resultStatus,
          stripe_status: stripeInv.status ?? null,
          status_synced: merge.statusSynced,
          ...(ledgerSynced ? {} : { ledger_synced: false }),
          ...(messages.length > 0 ? { message: messages.join(" ") } : {}),
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // ── VOID INVOICE ──
    //
    // Void says the invoice should never have existed, so it is refused for one
    // whose money was collected, written off or refunded (IP-22). This used to
    // read only stripe_invoice_id: an invoice with no Stripe twin was voided
    // whatever its status, and the Stripe branch's "Cannot void a paid invoice"
    // was swallowed by a catch that let through any message containing "void",
    // then the row was voided anyway. The list's bulk Void sends every selected
    // row, so one click voided paid and written-off invoices. The rule is
    // _shared/invoice-void.ts, shared with the screens that offer the button.
    if (action === "void") {
      const { invoice_id } = body;
      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, status, amount_due, amount_paid, stripe_invoice_id")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; void not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; void not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      // Refused before anything is written or asked of Stripe.
      const decision = invoiceVoidDecision(inv);
      if (decision.kind === "already_void") {
        return new Response(JSON.stringify({ success: true, already: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (decision.kind === "refuse") {
        return new Response(JSON.stringify({ error: decision.message, code: decision.code }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 409,
        });
      }

      // Stripe is asked what it holds, and its answer decides, never an error
      // message. Only an invoice Stripe still considers collectable is voided
      // there; a Stripe draft or void needs nothing, and one Stripe says is paid
      // is refused even when the local row has not caught up yet.
      let voidedInStripe: string | null = null;
      if (inv.stripe_invoice_id) {
        let stripeStatus: string | null = null;
        let stripeExists = true;
        try {
          stripeStatus = (await stripe.invoices.retrieve(inv.stripe_invoice_id)).status ?? null;
        } catch (e) {
          if ((e as { code?: unknown } | null)?.code !== "resource_missing") throw e;
          stripeExists = false;
          console.warn("[manage-invoices] void: the Stripe invoice no longer exists; voiding the local invoice only", {
            companyId,
            invoiceId: invoice_id,
            stripeInvoiceId: inv.stripe_invoice_id,
          });
        }
        const stripeRefusal = stripeExists ? stripeVoidRefusal(stripeStatus) : null;
        if (stripeRefusal) {
          return new Response(JSON.stringify({ error: stripeRefusal.message, code: stripeRefusal.code }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 409,
          });
        }
        if (stripeExists && (stripeStatus === "open" || stripeStatus === "uncollectible")) {
          try {
            await stripe.invoices.voidInvoice(inv.stripe_invoice_id);
            voidedInStripe = inv.stripe_invoice_id;
          } catch (stripeVoidErr) {
            // The customer may have paid the hosted invoice a moment ago, or
            // another void won the race. Ask again rather than read the error.
            const after = await stripe.invoices.retrieve(inv.stripe_invoice_id).then(
              (i) => i.status ?? null,
              () => null,
            );
            const paidRefusal = stripeVoidRefusal(after);
            if (paidRefusal) {
              return new Response(JSON.stringify({ error: paidRefusal.message, code: paidRefusal.code }), {
                headers: { ...corsHeaders, "Content-Type": "application/json" },
                status: 409,
              });
            }
            if (after !== "void") throw stripeVoidErr;
          }
        }
      }

      // One conditional statement. Collected money is preserved: zeroing
      // amount_paid erased real partial payments. The status filter re-checks
      // the rule, so a payment or write-off that landed since the read makes it
      // match nothing instead of being voided over.
      const { data: voided, error: voidErr } = await supabase
        .from("invoices")
        .update({
          status: "void",
          voided_at: new Date().toISOString(),
          void_reason: (body.reason as string)?.slice(0, 500) || null,
          voided_by: userId,
        })
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .in("status", [...VOIDABLE_INVOICE_STATUSES])
        .select("id");
      if (voidErr) {
        console.error("[manage-invoices] void: invoice update failed", {
          companyId,
          invoiceId: invoice_id,
          voidedInStripe,
          error: voidErr,
        });
        throw new Error("Could not void this invoice");
      }
      if (!voided || voided.length === 0) {
        console.error("[manage-invoices] void: the invoice changed before it could be voided; left as it is", {
          companyId,
          invoiceId: invoice_id,
          // Set when this call voided the Stripe twin while the local row moved on.
          voidedInStripe,
        });
        return new Response(
          JSON.stringify({
            error: "This invoice changed while it was being voided, so it was left as it is. Reload it and check.",
            code: "changed",
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 409 },
        );
      }

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── WRITE OFF AS BAD DEBT ──
    //
    // Distinct from void, and the distinction is the whole point. Void says the
    // invoice should never have existed and removes it from receivables.
    // Write-off says it was legitimate and will not be collected -- it stays in
    // the history as a loss, which is what makes it deductible and what keeps
    // collection-rate reporting honest. `bad_debt` has been in the
    // invoice_status enum since the beginning with nothing able to set it.
    if (action === "write_off") {
      const { invoice_id, reason } = body;
      if (!invoice_id) throw new Error("invoice_id required");
      if (!reason || !String(reason).trim()) {
        // Required, unlike void's optional reason: an unexplained write-off is
        // a hole in the books that nobody can reconstruct later.
        throw new Error("A reason is required to write off an invoice");
      }

      // updated_at is read so the write below lands only on the invoice as it
      // was judged here.
      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, status, amount_due, amount_paid, stripe_invoice_id, updated_at")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; write-off not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; write-off not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      // Refused before Stripe or the invoice is touched. This used to let a
      // draft that was never sent be booked as a loss, and a fully refunded
      // invoice too, since a refund leaves amount_due in place (IP-41). The rule
      // is _shared/invoice-write-off.ts.
      const decision = invoiceWriteOffDecision(inv);
      if (decision.kind === "already") {
        return new Response(JSON.stringify({ success: true, already: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (decision.kind === "refuse") {
        return new Response(JSON.stringify({ error: decision.message, code: decision.code }), {
          status: 409,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // amount_paid is preserved deliberately: a partly-paid invoice written off
      // is a loss of the REMAINDER, and zeroing it would erase money actually
      // collected.
      //
      // A compare-and-set on updated_at, which touch_updated_at bumps on every
      // write, as update and sync do. This wrote bad_debt with no condition, so
      // a payment that settled between the read above and this write (and
      // marked the invoice paid) was overwritten with a loss.
      const { data: woRows, error: woErr } = await supabase
        .from("invoices")
        .update({
          status: "bad_debt",
          written_off_at: new Date().toISOString(),
          write_off_reason: String(reason).slice(0, 500),
          written_off_by: userId,
        })
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .eq("updated_at", inv.updated_at)
        .select("id");
      if (woErr) throw woErr;
      if (!woRows?.length) {
        return new Response(
          JSON.stringify({
            error:
              "This invoice changed while it was being written off, so nothing was written off. Reload it and check whether a payment was just recorded.",
            code: "changed",
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      // Stop Stripe chasing a debt we have given up on. Best-effort: the
      // write-off is our accounting decision and must not fail because Stripe
      // is unreachable or the invoice was already voided there. It runs only
      // once the write-off is recorded: voiding first could leave an invoice
      // still open here whose Stripe copy could no longer be paid, when the
      // write failed or lost the race. Money that still settles against the
      // twin lands as a recovery, because SETTLED_PAYMENT_APPLIES_TO includes
      // bad_debt.
      if (inv.stripe_invoice_id) {
        try {
          const stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);
          if (stripeInv.status !== "void" && stripeInv.status !== "paid") {
            await stripe.invoices.voidInvoice(inv.stripe_invoice_id);
          }
        } catch (e) {
          console.warn("[manage-invoices] write-off: could not void in Stripe", (e as Error).message);
        }
      }

      return new Response(
        JSON.stringify({ success: true, written_off_cents: decision.outstandingCents }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // ── DELETE INVOICE ──
    //
    // A delete is for a draft made by mistake: one that never took money and
    // never started taking it. Anything else is voided, so the record of what
    // the customer was asked to pay, and what they paid, survives. This used to
    // refuse only an invoice Stripe said was paid, so a sent or paid invoice
    // with a cash or check payment was hard-deleted and its payments row was
    // left pointing at nothing. The rule is _shared/invoice-delete.ts, shared
    // with the edit screen that offers the button; only here can it count the
    // payments rows.
    if (action === "delete") {
      const { invoice_id } = body;
      if (!invoice_id) throw new Error("invoice_id required");
      // role_fence_delete keeps invoice deletes to the owner, and this
      // service-role client bypasses it, so the fence is restated here.
      if (caller.role !== "owner") {
        throw new Error("Forbidden: only the account owner can delete an invoice");
      }

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, status, amount_paid, job_id")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; delete not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; delete not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      // Every status counts: a failed or refunded attempt is still a ledger row
      // the delete would leave attached to nothing.
      const { count: paymentRows, error: payCountErr } = await supabase
        .from("payments")
        .select("id", { count: "exact", head: true })
        .eq("invoice_id", invoice_id)
        .eq("company_id", companyId);
      if (payCountErr || paymentRows === null) {
        console.error("[manage-invoices] Could not count this invoice's payments; delete not attempted", {
          companyId,
          invoiceId: invoice_id,
          error: payCountErr,
        });
        throw new Error("Could not check this invoice's payments; delete not attempted");
      }

      // Refused before anything is written or asked of Stripe.
      const blocker = invoiceDeleteBlocker(inv, paymentRows);
      if (blocker) {
        return new Response(JSON.stringify({ error: blocker.message, code: blocker.code }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 409,
        });
      }

      // Stripe is only READ before the local delete. A local draft whose Stripe
      // invoice is already open or paid means finalize's local write failed, and
      // the customer may be paying the hosted invoice right now: that is not a
      // draft, whatever the row says. This used to void the Stripe invoice and
      // then delete the row, which could leave Stripe voided and the row alive.
      let stripeDraftId: string | null = null;
      if (inv.stripe_invoice_id) {
        let stripeStatus: string | null = null;
        let stripeExists = true;
        try {
          stripeStatus = (await stripe.invoices.retrieve(inv.stripe_invoice_id)).status ?? null;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (!msg.toLowerCase().includes("no such")) throw e;
          stripeExists = false;
        }
        if (stripeExists && stripeStatus !== "draft" && stripeStatus !== "void") {
          return new Response(
            JSON.stringify({
              error: "Stripe has already issued this invoice, so it can't be deleted here. Sync it, then void it instead.",
              code: "not_draft",
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 409 },
          );
        }
        if (stripeExists && stripeStatus === "draft") stripeDraftId = inv.stripe_invoice_id;
      }

      // One conditional statement. Line items, property links and automation
      // enrollments cascade with the invoice. The WHERE clause re-checks draft
      // and nothing paid, because settle() and issueDraftsForCharge both move
      // an invoice off draft before any payments row or Stripe charge exists, so
      // a payment that raced this request makes it match nothing.
      const { data: deleted, error: delErr } = await supabase
        .from("invoices")
        .delete()
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .eq("status", "draft")
        .eq("amount_paid", 0)
        .select("id");
      if (delErr) throw delErr;
      if (!deleted || deleted.length === 0) {
        return new Response(
          JSON.stringify({
            error:
              "This invoice changed while it was being deleted, so nothing was deleted. Reload it and check whether a payment was just recorded or started.",
            code: "changed",
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 409 },
        );
      }

      // Best-effort, and only once the local row is gone: an orphaned Stripe
      // draft cannot charge anyone, while a local row that outlived its Stripe
      // twin could still be sent and paid.
      if (stripeDraftId) {
        try {
          await stripe.invoices.del(stripeDraftId);
        } catch (e) {
          console.error("[manage-invoices] invoice deleted, but its Stripe draft was not", {
            companyId,
            invoiceId: invoice_id,
            stripeInvoiceId: stripeDraftId,
            error: describeError(e),
          });
        }
      }

      // create moves a job to invoiced, drafts included, and nothing moved it
      // back, so a job whose only invoice was deleted read Invoiced for good and
      // never showed Requires Invoicing, which only a complete job does (XC-07).
      // With no invoice left that bills it (a void one does not), it goes back to
      // complete. The status it had before it was invoiced is not stored, and
      // Invoiced and Complete are closed alike everywhere else, so this only
      // brings back the flag.
      //
      // Not fatal: the invoice is already gone, and a retry would only be told
      // it was not found.
      // Only a job still at invoiced moves, so one the office has since moved by
      // hand, or put in the trash, is left alone. A create for the same job
      // between the count and the update can leave it complete with a live
      // invoice; the job page and the Jobs list look for invoices before they
      // flag it, so only the pipeline count would be off.
      if (inv.job_id) {
        const { count: liveInvoices, error: liveErr } = await supabase
          .from("invoices")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId)
          .eq("job_id", inv.job_id)
          .neq("status", "void");
        if (liveErr || liveInvoices === null) {
          console.error("[manage-invoices] invoice deleted, but its job's remaining invoices could not be counted; the job keeps its status", {
            companyId,
            invoiceId: invoice_id,
            jobId: inv.job_id,
            error: liveErr,
          });
        } else if (liveInvoices === 0) {
          const { error: jobErr } = await supabase
            .from("jobs")
            .update({ status: "complete" })
            .eq("id", inv.job_id)
            .eq("company_id", companyId)
            .eq("status", "invoiced")
            .is("deleted_at", null);
          if (jobErr) {
            console.error("[manage-invoices] invoice deleted, but its job was not put back to complete", {
              companyId,
              invoiceId: invoice_id,
              jobId: inv.job_id,
              error: jobErr,
            });
          }
        }
      }

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── UPDATE INVOICE ──
    if (action === "update") {
      const {
        invoice_id,
        line_items,
        due_date,
        description,
        notes,
        internal_notes,
        contract_text,
        location_id,
        accept_card,
        accept_ach,
      } = body;
      if (!invoice_id) throw new Error("invoice_id required");

      // Lines are judged before anything is read or written. Leaving
      // line_items out keeps the lines as they are; anything else must be a
      // valid set (IP-15).
      const lineCheck = line_items !== undefined && line_items !== null ? checkInvoiceLines(line_items) : null;
      if (lineCheck && lineCheck.ok === false) {
        return new Response(JSON.stringify({ error: lineCheck.message, code: "invalid_line_items" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const newLines = lineCheck && lineCheck.ok ? lineCheck : null;


      // IP-14, IP-18: the same decision as create, taken before anything is
      // written, so a refused internal note leaves the invoice as it was.
      const noteColumns = internal_notes !== undefined || contract_text !== undefined
        ? await invoiceNoteColumnsExist()
        : false;
      const notePlan = invoiceNoteColumnsPlan({
        internalNotes: internal_notes,
        contractText: contract_text,
        columnsExist: noteColumns,
      });
      if (notePlan.kind === "refuse") {
        return new Response(JSON.stringify({ error: notePlan.error, code: notePlan.code }), {
          status: notePlan.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // amount_paid and updated_at are read for the guards and for the
      // compare-and-set on the one invoice write below.
      const { data: existingInv, error: existingInvErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, status, accept_card, accept_ach, amount_paid, amount_due, updated_at")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .maybeSingle();
      if (existingInvErr) {
        console.error("[manage-invoices] Could not read this invoice; update not attempted", { companyId, error: existingInvErr });
        throw new Error("Could not read this invoice; update not attempted");
      }
      // A missing invoice used to fall through every guard and report success.
      if (!existingInv) throw new TenantAuthError(404, "Not found");

      // Every edit is refused before anything is written, the header included.
      // This used to write the description, notes and due date first and only
      // then refuse the lines, so a refused edit still rewrote a sent invoice
      // (IP-09). A sent invoice's amount is what the customer was asked to pay
      // and its due date drives past-due; changing either goes through void
      // and a corrected invoice.
      if (existingInv.status !== "draft") {
        return new Response(JSON.stringify({
          error: "This invoice has been sent, so it can no longer be edited. Void it and create a corrected invoice instead.",
          code: "not_draft",
        }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      // A draft that carries money is not really a draft (invoiceDeleteBlocker
      // says the same): re-pricing it would leave what was paid against a total
      // nobody agreed to.
      if (Math.round(Number(existingInv.amount_paid) || 0) > 0) {
        return new Response(JSON.stringify({
          error: "This invoice has payments recorded against it, so it can no longer be edited. Void it or refund the payments instead.",
          code: "not_draft",
        }), { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // collect_payment and auto_charge issue a draft without finalizing its
      // Stripe twin, and send_portal_email finalizes the twin last, so a twin
      // can already be open. Its hosted page is what payment reminders link
      // to, and a finalized Stripe invoice cannot take new lines, so an edit it
      // would not follow is refused rather than left billing the old total.
      let twin: Stripe.Invoice | null = null;
      if (existingInv.stripe_invoice_id) {
        try {
          twin = await stripe.invoices.retrieve(existingInv.stripe_invoice_id);
        } catch (twinErr) {
          // This used to log and carry on, writing here without knowing whether
          // the twin was issued, which is the split the guard below prevents.
          // Two failures are safe to edit through, without the Stripe sync: a
          // twin deleted at Stripe has no hosted page, and a tenant whose
          // Stripe connection is not ready has no reminders mailing one
          // (process-automations skips it), while finalize refuses a stale twin
          // once it is reconnected. Anything else might be an open twin.
          if (isStripeResourceMissing(twinErr) || twinErr instanceof ConnectNotReadyError) {
            console.warn("[manage-invoices] update: the Stripe copy is gone or Stripe is not connected; it will not be updated", {
              companyId,
              invoiceId: invoice_id,
              error: describeError(twinErr),
            });
          } else {
            console.error("[manage-invoices] update: the Stripe copy could not be read; nothing was changed", {
              companyId,
              invoiceId: invoice_id,
              error: describeError(twinErr),
            });
            return new Response(JSON.stringify({
              error: "Could not check the Stripe copy of this invoice, so nothing was changed. Try again.",
              code: "stripe_unavailable",
            }), { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        }
        if (twin && twin.status !== "draft") {
          return new Response(JSON.stringify({
            error:
              "This invoice was already issued in Stripe, so it can no longer be edited here. Sync it, then void it and create a corrected invoice if it needs changes.",
            code: "issued_in_stripe",
          }), { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      const updateData: Record<string, unknown> = {};
      if (description !== undefined) updateData.description = description || null;
      if (notes !== undefined) updateData.notes = notes || null;
      if (due_date !== undefined) updateData.due_date = due_date || null;
      if (location_id !== undefined) updateData.property_id = location_id || null;
      // partner_company_id / rev_share_* deliberately omitted -- see the create
      // branch above. The columns and their backing tables do not exist here.
      if (accept_card !== undefined) updateData.accept_card = !!accept_card;
      if (accept_ach !== undefined) updateData.accept_ach = !!accept_ach;
      // IP-14, IP-18: internal_notes and contract_text ride on the one
      // compare-and-set write below, whose result is checked, so a failed write
      // never answers note_columns over a lost note.
      Object.assign(updateData, notePlan.columns);
      if (newLines) updateData.amount_due = newLines.totalCents;

      if (Object.keys(updateData).length === 0) {
        return new Response(JSON.stringify({ success: true, note_columns: noteColumns }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Replacing the lines used to be delete, insert, write the total, none of
      // it checked, so a refused insert left the invoice with a total and no
      // lines. Now the new lines go in first, the invoice is written as a
      // compare-and-set, and only then do the old lines come out, by id. At no
      // step does the invoice have a total with no lines under it.
      let oldIds: string[] = [];
      let newIds: string[] = [];
      if (newLines) {
        const { data: oldRows, error: oldRowsErr } = await supabase
          .from("invoice_line_items")
          .select("id")
          .eq("invoice_id", invoice_id)
          .eq("company_id", companyId);
        if (oldRowsErr) {
          console.error("[manage-invoices] update: could not read the current line items", { companyId, invoiceId: invoice_id, error: oldRowsErr });
          throw new Error("Could not read the invoice's current line items; nothing was changed.");
        }
        oldIds = (oldRows ?? []).map((row) => row.id as string);

        const { data: inserted, error: insertErr } = await supabase
          .from("invoice_line_items")
          .insert(newLines.rows.map((li) => ({
            company_id: companyId,
            invoice_id,
            description: li.description,
            quantity: li.quantity,
            unit_amount: li.unit_amount,
            amount: li.amount,
          })))
          .select("id");
        if (insertErr) {
          console.error("[manage-invoices] update: new line items were refused", { companyId, invoiceId: invoice_id, error: insertErr });
          throw new Error("Could not save the new line items; nothing was changed.");
        }
        newIds = (inserted ?? []).map((row) => row.id as string);
      }

      // updated_at is set by touch_updated_at on every write, so matching it,
      // with status still draft, writes only over the invoice as it was read.
      // A second save of the same draft, a Send, or a charge that issued it in
      // the meantime makes this match nothing, and this save backs out.
      const { data: saved, error: saveErr } = await supabase
        .from("invoices")
        .update(updateData)
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .eq("status", "draft")
        .eq("updated_at", existingInv.updated_at)
        .select("id");
      if (saveErr || !saved || saved.length === 0) {
        if (newIds.length > 0) {
          const { error: backOutErr } = await supabase
            .from("invoice_line_items")
            .delete()
            .eq("company_id", companyId)
            .in("id", newIds);
          if (backOutErr) {
            console.error("[manage-invoices] update: the line items of an unsaved edit could not be removed", {
              companyId,
              invoiceId: invoice_id,
              error: backOutErr,
            });
          }
        }
        if (saveErr) {
          console.error("[manage-invoices] update: invoice write failed", { companyId, invoiceId: invoice_id, error: saveErr });
          throw new Error("Could not save the invoice; nothing was changed.");
        }
        return new Response(JSON.stringify({
          error:
            "This invoice was changed, sent or charged while you were editing it, so nothing was saved. Reload it and make your changes again.",
          code: "changed",
        }), { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      if (oldIds.length > 0) {
        const { error: oldDeleteErr } = await supabase
          .from("invoice_line_items")
          .delete()
          .eq("company_id", companyId)
          .in("id", oldIds);
        if (oldDeleteErr) {
          // The invoice carries the right total and both sets of lines. A
          // second save reads both as old and replaces them.
          console.error("[manage-invoices] update: saved, but the previous line items were not removed", {
            companyId,
            invoiceId: invoice_id,
            error: oldDeleteErr,
          });
          throw new Error("The invoice was saved, but its previous line items could not be removed. Save it again to clear them.");
        }
      }

      // Sync line items to Stripe, only once the invoice here is saved and
      // only while its twin is still a draft.
      if (newLines && existingInv.stripe_invoice_id && !twin) {
        console.warn("[manage-invoices] update: the Stripe copy was not read, so it was not updated", {
          companyId,
          invoiceId: invoice_id,
        });
      }
      if (newLines && twin && twin.status === "draft") {
        try {
          // Remove existing Stripe invoice items
          const existingItems = await stripe.invoiceItems.list({
            invoice: existingInv.stripe_invoice_id,
            limit: 100,
          });
          for (const item of existingItems.data) {
            await stripe.invoiceItems.del(item.id);
          }

          // Add updated line items to Stripe, on the customer the twin was
          // read with above.
          const twinCustomer = typeof twin.customer === "string" ? twin.customer : twin.customer?.id;
          for (const li of newLines.rows) {
            await stripe.invoiceItems.create({
              customer: twinCustomer,
              invoice: existingInv.stripe_invoice_id,
              description: li.description,
              amount: li.amount,
              currency: "usd",
            });
          }

          // Update Stripe invoice metadata
          if (description !== undefined || due_date !== undefined) {
            const stripeUpdate: { description?: string; days_until_due?: number } = {};
            if (description !== undefined) stripeUpdate.description = description || undefined;
            if (due_date) {
              stripeUpdate.days_until_due = Math.max(1, Math.ceil((new Date(due_date).getTime() - Date.now()) / 86400000));
            }
            if (Object.keys(stripeUpdate).length > 0) {
              await stripe.invoices.update(existingInv.stripe_invoice_id, stripeUpdate);
            }
          }

          // Sync payment-method toggles to Stripe.
          const finalCard = accept_card !== undefined ? !!accept_card : !!existingInv.accept_card;
          const finalAch = accept_ach !== undefined ? !!accept_ach : !!existingInv.accept_ach;
          if (accept_card !== undefined || accept_ach !== undefined) {
            const pmTypes: string[] = [];
            if (finalCard) pmTypes.push("card");
            if (finalAch) pmTypes.push("us_bank_account");
            await stripe.invoices.update(existingInv.stripe_invoice_id, {
              payment_settings: {
                payment_method_types: pmTypes.length > 0 ? pmTypes : undefined,
              },
            });
          }
        } catch (stripeErr) {
          console.error("[manage-invoices] Failed to sync update to Stripe:", stripeErr);
          // Don't throw — local update succeeded, Stripe sync is best-effort for drafts
        }
      }

      return new Response(JSON.stringify({ success: true, note_columns: noteColumns }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── LIST PAYOUTS ──
    // NOT TENANT-SCOPED, and cannot be from here: STRIPE_SECRET_KEY is the
    // shared PLATFORM account, so payouts and `balance` are platform-level
    // aggregates across every tenant, with no company_id to filter on. The
    // schema already anticipates the fix — companies.stripe_connect_account_id
    // — but routing these calls through a connected account is a product
    // change, not a tenant-scoping edit. Same for get_payout_detail,
    // list_charges, get_charge_detail and refund_charge below: their DB reads
    // are now company-scoped, the Stripe reads are still account-wide.
    if (action === "list_payouts") {
      const { limit = 25, starting_after, created_gte, created_lte } = body;
      const params: any = { limit };
      if (starting_after) params.starting_after = starting_after;
      const created: any = {};
      if (created_gte) created.gte = created_gte;
      if (created_lte) created.lte = created_lte;
      if (Object.keys(created).length > 0) params.created = created;

      const payouts = await stripe.payouts.list(params);

      // Also get balance for summary
      let balance = null;
      try {
        balance = await stripe.balance.retrieve();
      } catch (_) { /* restricted key may not have access */ }

      return new Response(JSON.stringify({
        payouts: payouts.data.map((p: any) => ({
          id: p.id,
          amount: p.amount,
          currency: p.currency,
          status: p.status,
          arrival_date: p.arrival_date,
          created: p.created,
          method: p.method,
          description: p.description,
          type: p.type,
        })),
        has_more: payouts.has_more,
        balance: balance ? {
          available: balance.available,
          pending: balance.pending,
        } : null,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── GET PAYOUT DETAIL ──
    if (action === "get_payout_detail") {
      const { payout_id } = body;
      if (!payout_id) throw new Error("payout_id is required");

      const payout = await stripe.payouts.retrieve(payout_id);

      // Get balance transactions for this payout
      const balanceTransactions = await stripe.balanceTransactions.list({
        payout: payout_id,
        limit: 100,
        expand: ["data.source", "data.source.customer"],
      });

      // Separate payment transactions and fees
      const transactions = balanceTransactions.data.map((bt: any) => {
        const source = bt.source;
        let customerName = null;
        let customerEmail = null;
        let chargeId = null;

        if (source && typeof source === "object") {
          chargeId = source.id || null;
          if (source.customer && typeof source.customer === "object") {
            customerName = source.customer.name || source.billing_details?.name || null;
            customerEmail = source.customer.email || source.billing_details?.email || null;
          } else if (source.billing_details) {
            customerName = source.billing_details.name || null;
            customerEmail = source.billing_details.email || null;
          }
        }

        return {
          id: bt.id,
          type: bt.type, // "charge", "stripe_fee", "payout", etc.
          amount: bt.amount,
          fee: bt.fee,
          net: bt.net,
          currency: bt.currency,
          created: bt.created,
          description: bt.description,
          charge_id: chargeId,
          customer_name: customerName,
          customer_email: customerEmail,
          reporting_category: bt.reporting_category,
        };
      });

      // Calculate summary
      const paymentTxs = transactions.filter((t: any) => t.type === "charge" || t.type === "payment");
      const totalGross = paymentTxs.reduce((s: number, t: any) => s + t.amount, 0);
      const totalFees = paymentTxs.reduce((s: number, t: any) => s + t.fee, 0);
      const totalNet = paymentTxs.reduce((s: number, t: any) => s + t.net, 0);

      return new Response(JSON.stringify({
        payout: {
          id: payout.id,
          amount: payout.amount,
          currency: payout.currency,
          status: payout.status,
          arrival_date: payout.arrival_date,
          created: payout.created,
          method: payout.method,
          type: payout.type,
          description: payout.description,
        },
        transactions,
        summary: {
          count: paymentTxs.length,
          gross: totalGross,
          fees: totalFees,
          net: totalNet,
          tips: 0, // Stripe doesn't have built-in tips
        },
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "list_charges") {
      const { limit = 100, created_gte, created_lte, payment_method } = body;
      const params: any = { limit, expand: ["data.customer"] };
      const created: any = {};
      if (created_gte) created.gte = created_gte;
      if (created_lte) created.lte = created_lte;
      if (Object.keys(created).length > 0) params.created = created;

      const charges = await stripe.charges.list(params);

      // Basil removed Charge.invoice (IP-17), so this sent invoice_id undefined
      // for every charge. The invoice now comes from this tenant's payments
      // ledger: by charge, then by payment intent for older rows. That is two
      // reads for the page rather than a Stripe call per charge, so a payment on
      // a Stripe-hosted invoice with no ledger row shows no invoice here; its
      // transaction page still finds it. A failed read is logged and leaves the
      // charges with no invoice rather than failing the list.
      type ChargeRef = { id: string; payment_intent: string | { id: string } | null };
      const intentOf = (ref: ChargeRef): string | null =>
        typeof ref.payment_intent === "string" ? ref.payment_intent : ref.payment_intent?.id ?? null;
      const chargeRefs = charges.data as ChargeRef[];
      const linkedInvoiceIds = new Map<string, string>();
      const linkedInvoices = new Map<string, { id: string; invoice_number: string | number | null }>();
      if (chargeRefs.length > 0) {
        const { data: byCharge, error: byChargeErr } = await supabase
          .from("payments")
          .select("stripe_charge_id, invoice_id")
          .eq("company_id", companyId)
          .in("stripe_charge_id", chargeRefs.map((ref) => ref.id));
        if (byChargeErr) {
          console.error("[manage-invoices] list_charges: charge ledger lookup failed; charges listed with no invoice", {
            companyId,
            error: byChargeErr,
          });
        } else {
          const rowsByCharge = new Map<string, Array<{ invoice_id: string | null }>>();
          for (const row of (byCharge ?? []) as Array<{ stripe_charge_id: string; invoice_id: string | null }>) {
            rowsByCharge.set(row.stripe_charge_id, [...(rowsByCharge.get(row.stripe_charge_id) ?? []), row]);
          }
          const undecided: ChargeRef[] = [];
          for (const ref of chargeRefs) {
            const link = ledgerInvoiceForCharge(rowsByCharge.get(ref.id) ?? []);
            if (link.invoiceId) linkedInvoiceIds.set(ref.id, link.invoiceId);
            else if (!link.decided) undecided.push(ref);
          }

          const intentIds = [...new Set(undecided.map(intentOf).filter((pi): pi is string => !!pi))];
          if (intentIds.length > 0) {
            const { data: byIntent, error: byIntentErr } = await supabase
              .from("payments")
              .select("stripe_payment_intent_id, invoice_id")
              .eq("company_id", companyId)
              .in("stripe_payment_intent_id", intentIds);
            if (byIntentErr) {
              console.error("[manage-invoices] list_charges: payment intent ledger lookup failed; those charges listed with no invoice", {
                companyId,
                error: byIntentErr,
              });
            } else {
              const rowsByIntent = new Map<string, Array<{ invoice_id: string | null }>>();
              for (const row of (byIntent ?? []) as Array<{ stripe_payment_intent_id: string; invoice_id: string | null }>) {
                rowsByIntent.set(row.stripe_payment_intent_id, [...(rowsByIntent.get(row.stripe_payment_intent_id) ?? []), row]);
              }
              for (const ref of undecided) {
                const pi = intentOf(ref);
                const link = ledgerInvoiceForCharge(pi ? rowsByIntent.get(pi) ?? [] : []);
                if (link.invoiceId) linkedInvoiceIds.set(ref.id, link.invoiceId);
              }
            }
          }

          const invoiceIds = [...new Set(linkedInvoiceIds.values())];
          if (invoiceIds.length > 0) {
            const { data: invoiceRows, error: invoiceRowsErr } = await supabase
              .from("invoices")
              .select("id, invoice_number")
              .eq("company_id", companyId)
              .in("id", invoiceIds);
            if (invoiceRowsErr) {
              console.error("[manage-invoices] list_charges: linked invoice lookup failed; charges listed with no invoice", {
                companyId,
                error: invoiceRowsErr,
              });
            } else {
              const byId = new Map(
                ((invoiceRows ?? []) as Array<{ id: string; invoice_number: string | number | null }>).map((row) => [row.id, row]),
              );
              for (const [chargeId, invoiceId] of linkedInvoiceIds) {
                const row = byId.get(invoiceId);
                if (row) linkedInvoices.set(chargeId, { id: row.id, invoice_number: row.invoice_number ?? null });
              }
            }
          }
        }
      }

      return new Response(JSON.stringify({
        charges: charges.data.map((c: any) => ({
          id: c.id,
          amount: c.amount,
          amount_refunded: c.amount_refunded,
          currency: c.currency,
          status: c.status,
          paid: c.paid,
          refunded: c.refunded,
          disputed: c.disputed,
          created: c.created,
          customer_name: c.customer?.name || c.billing_details?.name || null,
          customer_email: c.customer?.email || c.billing_details?.email || null,
          payment_method_type: c.payment_method_details?.type || "card",
          card_brand: c.payment_method_details?.card?.brand || null,
          card_last4: c.payment_method_details?.card?.last4 || null,
          description: c.description,
          invoice_id: linkedInvoices.get(c.id)?.id ?? null,
          invoice_number: linkedInvoices.get(c.id)?.invoice_number ?? null,
          receipt_url: c.receipt_url,
          metadata: c.metadata,
        })),
        has_more: charges.has_more,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SETUP PAYMENT METHOD (Create SetupIntent for saving card/ACH) ──
    if (action === "setup_payment_method") {
      const { customer_id, payment_type } = body; // payment_type: 'card' | 'us_bank_account'
      if (!customer_id) throw new Error("customer_id required");

      const { data: customer, error: customerErr } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customer_id)
        .eq("company_id", companyId)
        .single();
      if (customerErr && customerErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this customer; the payment link was not created", { companyId, error: customerErr });
        throw new Error("Could not read this customer; the payment link was not created");
      }
      if (!customer) throw new Error("Customer not found");

      // Find or create Stripe customer
      let stripeCustomerId: string;
      if (customer.email) {
        const existing = await stripe.customers.list({ email: customer.email, limit: 1 });
        if (existing.data.length > 0) {
          stripeCustomerId = existing.data[0].id;
        } else {
          const sc = await stripe.customers.create({ name: customer.name, email: customer.email });
          stripeCustomerId = sc.id;
        }
      } else {
        const sc = await stripe.customers.create({ name: customer.name });
        stripeCustomerId = sc.id;
      }

      const setupIntent = await stripe.setupIntents.create({
        customer: stripeCustomerId,
        payment_method_types: [payment_type || "card"],
        usage: "off_session",
      });

      return new Response(JSON.stringify({
        client_secret: setupIntent.client_secret,
        stripe_customer_id: stripeCustomerId,
        setup_intent_id: setupIntent.id,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SAVE PAYMENT METHOD (after SetupIntent succeeds) ──
    if (action === "save_payment_method") {
      const { customer_id, stripe_customer_id, setup_intent_id, autopay_enabled } = body;
      if (!customer_id || !stripe_customer_id || !setup_intent_id) {
        throw new Error("customer_id, stripe_customer_id, and setup_intent_id required");
      }
      // customer_id is caller-supplied and drives the writes below.
      await assertRowInTenant(caller, "customers", customer_id);

      const setupIntent = await stripe.setupIntents.retrieve(setup_intent_id);
      if (setupIntent.status !== "succeeded") {
        throw new Error("SetupIntent not yet succeeded");
      }

      const pmId = typeof setupIntent.payment_method === "string"
        ? setupIntent.payment_method
        : setupIntent.payment_method?.id;
      if (!pmId) throw new Error("No payment method found on SetupIntent");

      const pm = await stripe.paymentMethods.retrieve(pmId);

      // Set as default payment method on the Stripe customer
      await stripe.customers.update(stripe_customer_id, {
        invoice_settings: { default_payment_method: pmId },
      });

      // If autopay, clear other defaults for this customer
      if (autopay_enabled) {
        await supabase
          .from("customer_payment_methods")
          .update({ is_default: false, autopay_enabled: false })
          .eq("customer_id", customer_id)
          .eq("company_id", companyId);
      }

      // Save to our DB
      const paymentType = pm.type; // 'card' or 'us_bank_account'
      const brand = pm.card?.brand || (pm as any).us_bank_account?.bank_name || null;
      const last4 = pm.card?.last4 || (pm as any).us_bank_account?.last4 || null;

      const { data: saved, error: saveErr } = await supabase
        .from("customer_payment_methods")
        .insert({
          company_id: companyId,
          customer_id,
          stripe_customer_id,
          stripe_payment_method_id: pmId,
          payment_type: paymentType,
          brand,
          last4,
          exp_month: pm.card?.exp_month || null,
          exp_year: pm.card?.exp_year || null,
          is_default: true,
          autopay_enabled: autopay_enabled ?? false,
        })
        .select()
        .single();
      if (saveErr) throw saveErr;

      return new Response(JSON.stringify({ payment_method: saved }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── LIST PAYMENT METHODS for a customer ──
    if (action === "list_payment_methods") {
      const { customer_id } = body;
      if (!customer_id) throw new Error("customer_id required");

      const { data: methods, error: listErr } = await supabase
        .from("customer_payment_methods")
        .select("*")
        .eq("customer_id", customer_id)
        .eq("company_id", companyId)
        .order("created_at", { ascending: false });
      if (listErr) throw listErr;

      return new Response(JSON.stringify({ payment_methods: methods || [] }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── TOGGLE AUTOPAY ──
    if (action === "toggle_autopay") {
      const { payment_method_id, enabled } = body;
      if (!payment_method_id) throw new Error("payment_method_id required");

      const { data: pm, error: pmErr } = await supabase
        .from("customer_payment_methods")
        .select("*")
        .eq("id", payment_method_id)
        .eq("company_id", companyId)
        .single();
      if (pmErr && pmErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this payment method; autopay was not changed", { companyId, error: pmErr });
        throw new Error("Could not read this payment method; autopay was not changed");
      }
      if (!pm) throw new Error("Payment method not found");

      if (enabled) {
        // Disable other autopay for this customer
        await supabase
          .from("customer_payment_methods")
          .update({ autopay_enabled: false })
          .eq("customer_id", pm.customer_id)
          .eq("company_id", companyId);
      }

      await supabase
        .from("customer_payment_methods")
        .update({ autopay_enabled: enabled, is_default: enabled ? true : pm.is_default })
        .eq("id", payment_method_id)
        .eq("company_id", companyId);

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── DELETE PAYMENT METHOD ──
    if (action === "delete_payment_method") {
      const { payment_method_id } = body;
      if (!payment_method_id) throw new Error("payment_method_id required");

      const { data: pm, error: pmErr } = await supabase
        .from("customer_payment_methods")
        .select("stripe_payment_method_id")
        .eq("id", payment_method_id)
        .eq("company_id", companyId)
        .single();
      if (pmErr && pmErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this payment method; nothing was removed", { companyId, error: pmErr });
        throw new Error("Could not read this payment method; nothing was removed");
      }

      if (pm?.stripe_payment_method_id) {
        try {
          await stripe.paymentMethods.detach(pm.stripe_payment_method_id);
        } catch (_) { /* may already be detached */ }
      }

      await supabase.from("customer_payment_methods").delete().eq("id", payment_method_id).eq("company_id", companyId);

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── AUTO-CHARGE INVOICE (charge saved payment method) ──
    if (action === "auto_charge") {
      const { invoice_id } = body;
      if (!invoice_id) throw new Error("invoice_id required");

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("*, customers(name, email)")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .maybeSingle();
      // amount_due and amount_paid from this row decide how much is charged to
      // somebody's card. A read that failed must never reach that arithmetic,
      // and must not be reported as "Invoice not found".
      if (invErr) {
        console.error("[manage-invoices] autopay: invoice lookup failed", { companyId, invoiceId: invoice_id, error: invErr });
        throw new Error("Could not read this invoice; charge not attempted");
      }
      if (!inv) throw new Error("Invoice not found");
      if (inv.status === "paid") throw new Error("Invoice already paid");
      // IP-10. Refusing only "paid" let the office charge the saved card for an
      // invoice written off as bad debt, refunded or void. The office takes
      // money on exactly the statuses Collect Payment lists, and this is asked
      // before the method is read, a draft is issued or Stripe is touched.
      if (!isOfficePayableInvoiceStatus(inv.status)) {
        return new Response(JSON.stringify({
          error: `Invoice #${inv.invoice_number ?? ""} cannot take a payment (${inv.status})`,
          code: "invoice_not_payable",
        }), { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // Find autopay payment method for this customer
      const { data: methods, error: methodsErr } = await supabase
        .from("customer_payment_methods")
        .select("*")
        .eq("customer_id", inv.customer_id)
        .eq("company_id", companyId)
        .eq("autopay_enabled", true)
        .limit(1);
      // "No autopay payment method found" is the message an office manager acts
      // on — they go and re-enrol a customer who was already enrolled. Say which
      // it is.
      if (methodsErr) {
        console.error("[manage-invoices] autopay method lookup failed", { companyId, customerId: inv.customer_id, error: methodsErr });
        throw new Error("Could not read this customer's autopay method; charge not attempted");
      }

      if (!methods || methods.length === 0) {
        throw new Error("No autopay payment method found for this customer");
      }

      const pm = methods[0];
      const balance = inv.amount_due - inv.amount_paid;
      if (balance <= 0) throw new Error("No balance due");

      // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
      //
      // The stray `.eq("id", 1)` made this 22P02 (company_settings.id is a
      // uuid) on every autopay charge. The error was discarded, ccSettings came
      // back null, and the `?? 3` fallback quietly billed the customer a 3%
      // card surcharge — while all three tenants have cc_surcharge_pct = 0.00
      // configured. company_id is the key; the sibling read in collect_payment
      // below always had it right, which is why only autopay was affected.
      //
      // The fallback is gone with it. Guessing a percentage to add to somebody
      // else's card is not a recoverable mistake, so a settings read that fails
      // now stops the charge instead of inventing a fee.
      const { data: ccSettings, error: ccSettingsError } = await supabase
        .from("company_settings")
        .select("cc_surcharge_pct")
        .eq("company_id", companyId)
        .maybeSingle();
      if (ccSettingsError) {
        console.error("[manage-invoices] autopay surcharge lookup failed", { companyId, error: ccSettingsError });
        throw new Error("Could not read the card surcharge setting; charge not attempted");
      }
      const CC_SURCHARGE_PCT = Number(ccSettings?.cc_surcharge_pct ?? 0) / 100;
      const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
      const isCard = pm.payment_type === "card";
      const surchargeCents = isCard ? Math.round(balance * CC_SURCHARGE_PCT) : 0;
      const chargeAmount = balance + surchargeCents;

      // IP-11. A bank debit answers "processing" and changes nothing on the
      // invoice until the webhook credits it days later, so the balance still
      // reads owed. The idempotency key below lasts ten minutes; without this a
      // second click the next day debited the customer's bank again for the
      // full balance. Both Stripe customers that carry intents for this invoice
      // are listed (autopay's and the portal's), with list reads because they
      // are consistent where search can lag. The Connect check comes first and
      // on its own, so a tenant without Connect gets exactly that refusal.
      //
      // A payment that succeeded but is not yet booked (before the webhook
      // lands, or while Stripe retries a webhook that threw) leaves the balance
      // owed just the same, so the scan also refuses one that is neither this
      // invoice's stamp nor in the payments ledger.
      //
      // Collect Payment's saved-method debit names the customer, not the
      // invoice, and can come from any of the customer's saved methods, each
      // possibly on its own Stripe customer. So every saved method's Stripe
      // customer is listed too, and the scan is given invoices.customer_id to
      // match that debit by. A Collect Payment link names the invoices it pays
      // in its allocations, and its intent sits on the Stripe customer
      // collect_payment resolved by the payer's email or, for a payer without
      // one, the customer it stamped on the invoices it pays, which may be
      // another of this customer's invoices. Both of those are listed as well.
      assertStripeReady();
      let inFlight: InFlightDecision;
      try {
        const { data: savedMethods, error: savedMethodsErr } = await supabase
          .from("customer_payment_methods")
          .select("stripe_customer_id")
          .eq("customer_id", inv.customer_id)
          .eq("company_id", companyId);
        if (savedMethodsErr) throw savedMethodsErr;
        const savedStripeCustomerIds = (savedMethods ?? []).map(
          (row: { stripe_customer_id: string | null }) => row.stripe_customer_id,
        );
        const { data: stampedInvoices, error: stampedInvoicesErr } = await supabase
          .from("invoices")
          .select("stripe_customer_id")
          .eq("company_id", companyId)
          .eq("customer_id", inv.customer_id)
          .not("stripe_customer_id", "is", null);
        if (stampedInvoicesErr) throw stampedInvoicesErr;
        const invoiceStripeCustomerIds = (stampedInvoices ?? []).map(
          (row: { stripe_customer_id: string | null }) => row.stripe_customer_id,
        );
        const payerEmail: string | null = inv.customers?.email || null;
        const emailStripeCustomerIds = payerEmail
          ? (await stripe.customers.list({ email: payerEmail, limit: 10 })).data.map((c) => c.id)
          : [];
        const createdGte = Math.floor(Date.now() / 1000) - IN_FLIGHT_LOOKBACK_SECONDS;
        inFlight = await scanForInFlightInvoicePayment({
          invoiceId: inv.id,
          crmCustomerId: inv.customer_id,
          customerIds: [
            pm.stripe_customer_id,
            inv.stripe_customer_id,
            ...savedStripeCustomerIds,
            ...invoiceStripeCustomerIds,
            ...emailStripeCustomerIds,
          ],
          createdGte,
          invoiceStampIntentId: inv.stripe_payment_intent_id ?? null,
          listPage: (customer, startingAfter) =>
            stripe.paymentIntents.list({
              customer,
              created: { gte: createdGte },
              limit: 100,
              ...(startingAfter ? { starting_after: startingAfter } : {}),
            }),
          // Scoped to this tenant. An intent id is unique across Stripe, so a
          // narrower read can only find fewer rows and refuse more; it can never
          // let a charge through twice.
          readRecordedIntentIds: async (intentIds) => {
            const { data: booked, error: bookedErr } = await supabase
              .from("payments")
              .select("stripe_payment_intent_id, invoice_id")
              .eq("company_id", companyId)
              .in("stripe_payment_intent_id", intentIds);
            if (bookedErr) throw bookedErr;
            return (booked ?? [])
              .filter((row: { invoice_id: string | null }) => row.invoice_id === inv.id || row.invoice_id === null)
              .map((row: { stripe_payment_intent_id: string | null }) => row.stripe_payment_intent_id)
              .filter((id: string | null): id is string => !!id);
          },
        });
      } catch (lookupErr) {
        // Stripe, the saved methods or the ledger could not be read. Not
        // knowing is not "clear": refuse with the same 409 as a scan cut short,
        // which the invoice page shows as "Charge not attempted" rather than a
        // generic failure.
        console.error("[manage-invoices] autopay: in-flight payment lookup failed; charge not attempted", {
          companyId,
          invoiceId: inv.id,
          error: lookupErr,
        });
        const refusal = inFlightChargeRefusal({ kind: "unknown" }, inv.invoice_number);
        return new Response(JSON.stringify({
          error: refusal.error,
          code: refusal.code,
        }), { status: refusal.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      if (inFlight.kind !== "clear") {
        const refusal = inFlightChargeRefusal(inFlight, inv.invoice_number);
        return new Response(JSON.stringify({
          error: refusal.error,
          code: refusal.code,
          ...(inFlight.kind === "in_flight" ? { payment_intent_id: inFlight.intentId } : {}),
        }), { status: refusal.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // A draft is issued before it is charged, and goes back only when the
      // charge provably moved nothing. An ACH debit answers "processing" and
      // books nothing here for days; a draft in that state must not be
      // deletable. See issueDraftsForCharge, which also refuses when the draft
      // was edited after `balance` was read.
      const issued = inv.status === "draft" ? await issueDraftsForCharge([inv]) : [];

      // Create a PaymentIntent and charge off-session
      const feeLineDescription = `Credit Card Processing Fee (${surchargePctLabel}%)`;
      let paymentIntent: Stripe.PaymentIntent;
      try {
        paymentIntent = await stripe.paymentIntents.create({
          amount: chargeAmount,
          currency: inv.currency || "usd",
          customer: pm.stripe_customer_id,
          payment_method: pm.stripe_payment_method_id,
          off_session: true,
          confirm: true,
          description: isCard
            ? `Invoice #${inv.invoice_number || inv.id.slice(0, 6)} (incl. ${surchargePctLabel}% card fee)`
            : `Invoice #${inv.invoice_number || inv.id.slice(0, 6)}`,
          metadata: {
            invoice_id: inv.id,
            customer_id: inv.customer_id,
            base_amount_cents: String(balance),
            surcharge_cents: String(surchargeCents),
            // stripe-webhook's payment_intent.succeeded credits this same
            // intent, and for an ACH debit it is the only writer that ever
            // will. These tell it to book the money the way this action does:
            // the fee as a line on the invoice (raising amount_due, unlike a
            // portal payment), under this label, paid by this kind of method.
            // payment_method_types cannot say which, because an intent created
            // without them may list several.
            fee_on_invoice: "1",
            surcharge_label: feeLineDescription,
            source: "autopay",
            payment_type: isCard ? "card" : "ach",
          },
        }, {
          // A double click, or a retry after a timeout, must not charge the card
          // twice. The ten-minute window means a genuine second attempt on the
          // same method for the same amount waits that long.
          idempotencyKey: `inv-autopay-${pm.id}-${inv.id}-${balance}-${surchargeCents}-${Math.floor(Date.now() / 600_000)}`,
        });
      } catch (chargeErr) {
        if (chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { error: chargeErr })) {
          await releaseIssuedDrafts(issued);
        }
        throw chargeErr;
      }
      if (chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { status: paymentIntent.status })) {
        await releaseIssuedDrafts(issued);
      }

      let alreadyRecorded = false;
      if (paymentIntent.status === "succeeded") {
        const unreconciled = () =>
          new Error(
            `Payment of ${chargeAmount} cents succeeded (${paymentIntent.id}) but the invoice could not be updated. Do not retry this charge; reconcile the invoice manually.`,
          );

        // IP-02. This used to add the charge to amount_paid and stop: no
        // stripe_payment_intent_id, no payments row. The webhook's
        // payment_intent.succeeded then found an invoice that did not carry
        // this intent and credited it AGAIN, so every successful Charge Card
        // read paid twice over once the Connect webhook arrived.
        //
        // The credit is decided in _shared/intent-credit.ts, the decision the
        // webhook and the portal make too, and the UPDATE writes the patch it
        // returns, stamp included. The fee still raises the invoice's TOTAL as
        // well as its paid amount (surchargeOnInvoice), as collect_payment's
        // settle does, so the invoice never reads over-paid.
        //
        // COMPARE AND SET on the totals and the stamp that were read: if the
        // webhook, or any other payment, landed in between, this matches no row
        // and the loop reads the invoice again rather than overwriting it.
        let current: { amount_due: number; amount_paid: number; stripe_payment_intent_id: string | null } = {
          amount_due: inv.amount_due,
          amount_paid: inv.amount_paid,
          stripe_payment_intent_id: inv.stripe_payment_intent_id ?? null,
        };
        let credited: Extract<IntentCreditDecision, { kind: "credit" }> | null = null;
        for (let attempt = 0; attempt < 3 && !credited && !alreadyRecorded; attempt++) {
          const { data: booked, error: bookedErr } = await supabase
            .from("payments")
            .select("id")
            .eq("stripe_payment_intent_id", paymentIntent.id)
            .limit(1);
          if (bookedErr) {
            console.error("[manage-invoices] autopay: card charged but the payments ledger could not be read; invoice NOT credited", {
              companyId,
              invoiceId: invoice_id,
              paymentIntentId: paymentIntent.id,
              error: bookedErr,
            });
            throw unreconciled();
          }
          const decision = decideIntentCredit({
            intentId: paymentIntent.id,
            baseCents: balance,
            surchargeCents,
            surchargeOnInvoice: true,
            nowIso: new Date().toISOString(),
            invoice: current,
            ledgerBooked: (booked || []).length > 0,
          });
          if (decision.kind === "guard_unreadable") throw unreconciled();
          if (decision.kind === "already_recorded") {
            // The webhook credited it first. It books its own row and sends
            // the payment emails.
            alreadyRecorded = true;
            break;
          }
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
            .eq("id", invoice_id)
            .eq("company_id", companyId)
            .eq("amount_paid", decision.casFrom.amount_paid)
            .eq("amount_due", decision.casFrom.amount_due);
          if (decision.casFrom.stripe_payment_intent_id) {
            creditUpdate.eq("stripe_payment_intent_id", decision.casFrom.stripe_payment_intent_id);
          } else {
            creditUpdate.is("stripe_payment_intent_id", null);
          }
          const { data: creditRows, error: paidUpdErr } = await creditUpdate.select("id");
          // An unchecked result meant a successful charge could leave the invoice
          // sitting unpaid, and the office would autopay it again.
          if (paidUpdErr) {
            console.error("[manage-invoices] autopay: card charged but invoice NOT marked paid", {
              companyId,
              invoiceId: invoice_id,
              paymentIntentId: paymentIntent.id,
              chargeAmount,
              error: paidUpdErr,
            });
            throw unreconciled();
          }
          if (creditRows && creditRows.length > 0) {
            credited = decision;
            break;
          }
          // Something moved the row after it was read. Read it again and decide again.
          const { data: fresh, error: freshErr } = await supabase
            .from("invoices")
            .select("id, amount_due, amount_paid, stripe_payment_intent_id")
            .eq("id", invoice_id)
            .eq("company_id", companyId)
            .maybeSingle();
          if (freshErr || !fresh) {
            console.error("[manage-invoices] autopay: card charged, the credit matched no row, and the invoice could not be read again", {
              companyId,
              invoiceId: invoice_id,
              paymentIntentId: paymentIntent.id,
              error: freshErr,
            });
            throw unreconciled();
          }
          current = {
            amount_due: fresh.amount_due,
            amount_paid: fresh.amount_paid,
            stripe_payment_intent_id: fresh.stripe_payment_intent_id ?? null,
          };
        }
        if (!credited && !alreadyRecorded) {
          console.error("[manage-invoices] autopay: card charged but the invoice kept changing under the credit; NOT credited", {
            companyId,
            invoiceId: invoice_id,
            paymentIntentId: paymentIntent.id,
            chargeAmount,
          });
          throw unreconciled();
        }

        // Everything below runs only after THIS action's credit landed. That
        // ordering is the invariant in _shared/intent-credit.ts: a payments row
        // for this intent tells the webhook the invoice has been credited, so it
        // must never exist for a credit that did not happen.
        if (credited) {
          // Book the card surcharge as revenue. Below the credit, so a webhook
          // that credited first cannot leave the invoice with two fee lines.
          if (credited.feeLineCents > 0) {
            const { error: feeLineErr } = await supabase.from("invoice_line_items").insert({
              company_id: companyId,
              invoice_id,
              description: feeLineDescription,
              quantity: 1,
              unit_amount: credited.feeLineCents,
              amount: credited.feeLineCents,
            });
            // The totals already include the fee, which is right: the card was
            // charged it. What a failure costs is the line-item breakdown.
            if (feeLineErr) {
              console.error("[manage-invoices] autopay: surcharge line item NOT recorded; the invoice total includes a fee with no line to explain it", {
                companyId,
                invoiceId: invoice_id,
                surchargeCents: credited.feeLineCents,
                error: feeLineErr,
              });
            }
          }

          const chargeId = typeof paymentIntent.latest_charge === "string"
            ? paymentIntent.latest_charge
            : (paymentIntent.latest_charge?.id ?? null);
          const { error: payErr } = await supabase.from("payments").insert({
            company_id: companyId,
            invoice_id,
            customer_id: inv.customer_id,
            amount_cents: paymentIntent.amount_received || credited.ledger.amount_cents,
            net_cents: credited.ledger.net_cents,
            fee_cents: credited.ledger.fee_cents,
            method: isCard ? "card" : "ach",
            status: "succeeded",
            notes: `Autopay ${pm.brand || pm.payment_type} •••• ${pm.last4 || "----"}`,
            stripe_payment_intent_id: credited.ledger.stripe_payment_intent_id,
            stripe_charge_id: chargeId,
          });
          // 23505 is payments_stripe_charge_uk: the webhook booked this charge.
          // Anything else is logged, not thrown. The invoice is credited and
          // stamped, so the webhook's next delivery finds the stamp and writes
          // the row; throwing here would only tell the office to reconcile a
          // payment that is already right.
          if (payErr && payErr.code !== "23505") {
            console.error("[manage-invoices] autopay: invoice credited but the payments row was NOT written; the webhook repairs it from the stamp", {
              companyId,
              invoiceId: invoice_id,
              paymentIntentId: paymentIntent.id,
              error: payErr,
            });
          }

          // The customer's receipt and the office's notification. Before IP-02
          // they came from the webhook's second credit of this same charge; now
          // the webhook finds this credit already recorded and sends nothing, so
          // they go from here, the one writer whose credit landed. When the
          // webhook credits first, this block does not run and the webhook
          // sends. Same figures the webhook would send, so the mail does not
          // depend on which of the two won.
          await sendPaymentEmails(supabase, "manage-invoices auto_charge", {
            companyId,
            amountPaidCents: credited.creditCents,
            paymentType: "invoice_payment",
            reference: inv.invoice_number ? `Invoice #${inv.invoice_number}` : null,
            customerId: inv.customer_id,
            customerEmailFallback: null,
          });
        }
      }

      return new Response(JSON.stringify({
        success: paymentIntent.status === "succeeded",
        status: paymentIntent.status,
        payment_intent_id: paymentIntent.id,
        ...(alreadyRecorded ? { already_recorded: true } : {}),
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── COLLECT PAYMENT (one payment applied across one or more invoices) ──
    // Powers the Collect Payment screen. The client chooses WHICH invoices and
    // HOW MUCH, but every balance is re-derived from the invoice rows here — a
    // tampered payload can never move more money than the invoices actually owe.
    if (action === "collect_payment") {
      const { allocations, method, payment_method_id, note, save_payment_method } = body;

      if (!Array.isArray(allocations) || allocations.length === 0) {
        throw new Error("allocations required");
      }
      if (allocations.length > 100) throw new Error("Too many invoices in a single payment");

      // Methods that move money through Stripe vs. ones we only write down.
      const CHECKOUT_METHODS = ["card", "ach"];
      const RECORD_METHODS: Record<string, { enum: "card" | "ach" | "cash" | "check" | "other"; label: string }> = {
        record_card: { enum: "card", label: "Credit/Debit Card" },
        record_ach: { enum: "ach", label: "Bank Payment (ACH)" },
        cash: { enum: "cash", label: "Cash" },
        check: { enum: "check", label: "Check" },
        cashapp: { enum: "other", label: "Cash App" },
        paypal: { enum: "other", label: "PayPal" },
        venmo: { enum: "other", label: "Venmo" },
        zelle: { enum: "other", label: "Zelle" },
        other: { enum: "other", label: "Other" },
      };
      const isCheckout = CHECKOUT_METHODS.includes(method);
      const isSaved = method === "saved";
      if (!isCheckout && !isSaved && !RECORD_METHODS[method]) {
        throw new Error(`Unsupported payment method: ${method}`);
      }

      // ── Re-derive every balance from the invoices themselves ──
      const allocIds = [...new Set(allocations.map((a: { invoice_id: string }) => String(a.invoice_id)))];
      const { data: invRows, error: invErr } = await supabase
        .from("invoices")
        .select("id, invoice_number, customer_id, amount_due, amount_paid, status, currency, stripe_customer_id, stripe_payment_intent_id")
        .eq("company_id", companyId)
        .in("id", allocIds);
      if (invErr) throw invErr;
      // A short read means at least one id is missing or belongs to another
      // tenant — deliberately indistinguishable from "does not exist".
      if (!invRows || invRows.length !== allocIds.length) throw new TenantAuthError(404, "Not found");

      if (new Set(invRows.map((r) => r.customer_id)).size > 1) {
        throw new Error("All invoices in one payment must belong to the same client");
      }
      const payerId = invRows[0].customer_id;

      const priced = allocations.map((a: { invoice_id: string; amount_cents: number }) => {
        const inv = invRows.find((r) => r.id === a.invoice_id)!;
        // The shared office rule (IP-10), which also refuses a fully refunded
        // invoice. The Collect Payment page never listed one.
        if (!isOfficePayableInvoiceStatus(inv.status)) {
          throw new Error(`Invoice #${inv.invoice_number ?? ""} cannot take a payment (${inv.status})`);
        }
        const balance = Math.max(0, (inv.amount_due || 0) - (inv.amount_paid || 0));
        const requested = Math.round(Number(a.amount_cents));
        if (!Number.isInteger(requested) || requested <= 0) {
          throw new Error(`Enter a valid amount for invoice #${inv.invoice_number ?? ""}`);
        }
        if (requested > balance) {
          throw new Error(`Payment exceeds the balance on invoice #${inv.invoice_number ?? ""}`);
        }
        return { invoice: inv, amount_cents: requested };
      });

      const baseCents = priced.reduce((s, p) => s + p.amount_cents, 0);
      if (baseCents <= 0) throw new Error("Nothing to charge");

      // The drafts in this payment. The saved-method and Checkout branches issue
      // them before Stripe can move money against them (see
      // issueDraftsForCharge); a record-only payment needs nothing, because
      // settle() moves each invoice off draft before it writes a payments row.
      // Each is passed as it was priced, once, so an edit saved since is caught.
      const drafts = [
        ...new Map(priced.filter((p) => p.invoice.status === "draft").map((p) => [p.invoice.id, p.invoice])).values(),
      ];

      // A saved method decides card-vs-ACH, and therefore the surcharge, so it
      // has to be resolved before anything is priced.
      let savedPm:
        | {
          id: string;
          payment_type: string;
          stripe_customer_id: string;
          stripe_payment_method_id: string;
          brand: string | null;
          last4: string | null;
        }
        | null = null;
      if (isSaved) {
        if (!payment_method_id) throw new Error("payment_method_id required");
        const { data: pm, error: pmErr } = await supabase
          .from("customer_payment_methods")
          .select("id, payment_type, stripe_customer_id, stripe_payment_method_id, brand, last4")
          .eq("id", payment_method_id)
          .eq("company_id", companyId)
          .eq("customer_id", payerId)
          .maybeSingle();
        if (pmErr) {
          console.error("[manage-invoices] Could not read the saved payment method; no card was charged", { companyId, error: pmErr });
          throw new Error("Could not read the saved payment method; no card was charged");
        }
        if (!pm) throw new TenantAuthError(404, "Not found");
        savedPm = pm;
      }

      // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
      // Same reasoning as the autopay path above: a swallowed error here would
      // add a percentage nobody configured to a customer's card.
      const { data: ccSettings, error: ccSettingsError } = await supabase
        .from("company_settings")
        .select("cc_surcharge_pct")
        .eq("company_id", companyId)
        .maybeSingle();
      if (ccSettingsError) {
        console.error("[manage-invoices] surcharge lookup failed", { companyId, error: ccSettingsError });
        throw new Error("Could not read the card surcharge setting; payment not attempted");
      }
      const CC_SURCHARGE_PCT = Number(ccSettings?.cc_surcharge_pct ?? 0) / 100;
      const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
      const isCard = method === "card" || method === "record_card" ||
        (isSaved && savedPm?.payment_type === "card");
      const surchargeCents = isCard ? Math.round(baseCents * CC_SURCHARGE_PCT) : 0;
      const totalCents = baseCents + surchargeCents;
      const feeDescription = `Credit Card Processing Fee (${surchargePctLabel}%)`;

      // Credits the invoices and writes the payment ledger rows. Used by the
      // saved-card and record-only paths; a Checkout redirect (and a saved bank
      // account debit that returns "processing") settles in stripe-webhook once
      // the money has actually landed.
      const settle = async (opts: {
        methodEnum: "card" | "ach" | "cash" | "check" | "other";
        noteText: string;
        paymentIntentId?: string | null;
      }) => {
        for (let i = 0; i < priced.length; i++) {
          const p = priced[i];
          // The card fee rides on the first invoice. It raises that invoice's
          // TOTAL as well as its paid amount — booking only the payment side
          // would leave the invoice reading as over-paid.
          const fee = i === 0 ? surchargeCents : 0;

          if (opts.paymentIntentId) {
            // Stripe saved-method payment: go through the shared decideIntentCredit
            // + compare-and-set so a concurrent payment_intent.succeeded webhook
            // delivery can never credit the same invoice twice (IP-57).
            const { data: booked, error: bookedErr } = await supabase
              .from("payments")
              .select("id")
              .eq("stripe_payment_intent_id", opts.paymentIntentId)
              .eq("invoice_id", p.invoice.id)
              .limit(1);
            if (bookedErr) throw bookedErr;

            const decision = decideIntentCredit({
              intentId: opts.paymentIntentId,
              baseCents: p.amount_cents,
              surchargeCents: fee,
              surchargeOnInvoice: fee > 0,
              nowIso: new Date().toISOString(),
              invoice: {
                amount_due: p.invoice.amount_due,
                amount_paid: p.invoice.amount_paid,
                stripe_payment_intent_id: p.invoice.stripe_payment_intent_id ?? null,
              },
              ledgerBooked: (booked || []).length > 0,
            });
            if (decision.kind === "guard_unreadable") {
              throw new Error("Could not verify payment ledger guard");
            }
            if (decision.kind === "already_recorded") {
              if (decision.writeLedgerRow) {
                const { error: repairErr } = await supabase.from("payments").insert({
                  company_id: companyId,
                  invoice_id: p.invoice.id,
                  customer_id: payerId,
                  amount_cents: decision.ledger.amount_cents,
                  net_cents: decision.ledger.net_cents,
                  fee_cents: decision.ledger.fee_cents,
                  method: opts.methodEnum,
                  status: "succeeded",
                  notes: opts.noteText,
                  stripe_payment_intent_id: opts.paymentIntentId,
                });
                if (repairErr) throw repairErr;
              }
              continue;
            }

            const patch = decision.invoicePatch;
            const casUpdate = supabase
              .from("invoices")
              .update({
                amount_due: patch.amount_due,
                amount_paid: patch.amount_paid,
                status: patch.status,
                paid_at: patch.paid_at,
                stripe_payment_intent_id: patch.stripe_payment_intent_id,
              })
              .eq("id", p.invoice.id)
              .eq("company_id", companyId)
              .eq("amount_due", decision.casFrom.amount_due)
              .eq("amount_paid", decision.casFrom.amount_paid);
            if (decision.casFrom.stripe_payment_intent_id) {
              casUpdate.eq("stripe_payment_intent_id", decision.casFrom.stripe_payment_intent_id);
            } else {
              casUpdate.is("stripe_payment_intent_id", null);
            }
            const { data: casRows, error: upErr } = await casUpdate.select("id");
            if (upErr) throw upErr;
            if (!casRows || casRows.length === 0) {
              const { data: curInv, error: curErr } = await supabase
                .from("invoices")
                .select("stripe_payment_intent_id")
                .eq("id", p.invoice.id)
                .eq("company_id", companyId)
                .maybeSingle();
              if (curErr) throw curErr;
              if (curInv?.stripe_payment_intent_id === opts.paymentIntentId) continue;
              throw new Error(`Invoice #${p.invoice.invoice_number ?? p.invoice.id} changed while recording payment`);
            }

            if (decision.feeLineCents > 0) {
              const { error: feeErr } = await supabase.from("invoice_line_items").insert({
                company_id: companyId,
                invoice_id: p.invoice.id,
                description: feeDescription,
                quantity: 1,
                unit_amount: decision.feeLineCents,
                amount: decision.feeLineCents,
              });
              if (feeErr) throw feeErr;
            }

            const { error: payErr } = await supabase.from("payments").insert({
              company_id: companyId,
              invoice_id: p.invoice.id,
              customer_id: payerId,
              amount_cents: decision.ledger.amount_cents,
              net_cents: decision.ledger.net_cents,
              fee_cents: decision.ledger.fee_cents,
              method: opts.methodEnum,
              status: "succeeded",
              notes: opts.noteText,
              stripe_payment_intent_id: opts.paymentIntentId,
            });
            if (payErr) throw payErr;
            continue;
          }

          const newDue = (p.invoice.amount_due || 0) + fee;
          const newPaid = (p.invoice.amount_paid || 0) + p.amount_cents + fee;
          const fullyPaid = newPaid >= newDue;

          if (fee > 0) {
            const { error: feeErr } = await supabase.from("invoice_line_items").insert({
              company_id: companyId,
              invoice_id: p.invoice.id,
              description: feeDescription,
              quantity: 1,
              unit_amount: fee,
              amount: fee,
            });
            if (feeErr) throw feeErr;
          }

          const { error: upErr } = await supabase
            .from("invoices")
            .update({
              amount_due: newDue,
              amount_paid: newPaid,
              status: fullyPaid ? "paid" : "partial",
              paid_at: fullyPaid ? new Date().toISOString() : null,
            })
            .eq("id", p.invoice.id)
            .eq("company_id", companyId);
          if (upErr) throw upErr;

          const { error: payErr } = await supabase.from("payments").insert({
            company_id: companyId,
            invoice_id: p.invoice.id,
            customer_id: payerId,
            amount_cents: p.amount_cents + fee,
            net_cents: p.amount_cents,
            fee_cents: fee,
            method: opts.methodEnum,
            status: "succeeded",
            notes: opts.noteText,
            stripe_payment_intent_id: null,
          });
          if (payErr) throw payErr;
        }
      };

      // IP-57. Before issuing any draft or taking a Stripe charge (saved method
      // OR Checkout), scan every allocated invoice for an in-flight or settled-
      // but-unbooked payment and refuse with the same 409s auto_charge uses.
      const refuseIfAnyAllocationInFlight = async (
        extraStripeCustomerIds: Array<string | null | undefined>,
        payerEmailHint?: string | null,
      ): Promise<Response | null> => {
        assertStripeReady();
        const pageCache = new Map<string, { data: Stripe.PaymentIntent[]; has_more: boolean }>();
        const createdGte = Math.floor(Date.now() / 1000) - IN_FLIGHT_LOOKBACK_SECONDS;
        let customerIds: Array<string | null | undefined>;
        try {
          const { data: savedMethods, error: savedMethodsErr } = await supabase
            .from("customer_payment_methods")
            .select("stripe_customer_id")
            .eq("customer_id", payerId)
            .eq("company_id", companyId);
          if (savedMethodsErr) throw savedMethodsErr;
          const savedStripeCustomerIds = (savedMethods ?? []).map(
            (row: { stripe_customer_id: string | null }) => row.stripe_customer_id,
          );
          const { data: stampedInvoices, error: stampedInvoicesErr } = await supabase
            .from("invoices")
            .select("stripe_customer_id")
            .eq("company_id", companyId)
            .eq("customer_id", payerId)
            .not("stripe_customer_id", "is", null);
          if (stampedInvoicesErr) throw stampedInvoicesErr;
          const invoiceStripeCustomerIds = (stampedInvoices ?? []).map(
            (row: { stripe_customer_id: string | null }) => row.stripe_customer_id,
          );
          let payerEmail = payerEmailHint ?? null;
          if (payerEmail === null && payerEmailHint === undefined) {
            const { data: custRow, error: custRowErr } = await supabase
              .from("customers")
              .select("email")
              .eq("id", payerId)
              .eq("company_id", companyId)
              .maybeSingle();
            if (custRowErr) throw custRowErr;
            payerEmail = (custRow?.email as string | null) ?? null;
          }
          const emailStripeCustomerIds = payerEmail
            ? (await stripe.customers.list({ email: payerEmail, limit: 10 })).data.map((c) => c.id)
            : [];
          customerIds = [
            ...extraStripeCustomerIds,
            ...savedStripeCustomerIds,
            ...invoiceStripeCustomerIds,
            ...emailStripeCustomerIds,
          ];
        } catch (lookupErr) {
          console.error("[manage-invoices] collect_payment: in-flight customer lookup failed; charge not attempted", {
            companyId,
            payerId,
            error: lookupErr,
          });
          const refusal = inFlightChargeRefusal({ kind: "unknown" }, priced[0].invoice.invoice_number);
          return new Response(JSON.stringify({ error: refusal.error, code: refusal.code }), {
            status: refusal.status,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const listPage = async (customer: string, startingAfter: string | undefined) => {
          const cacheKey = `${customer}|${startingAfter ?? ""}`;
          const cached = pageCache.get(cacheKey);
          if (cached) return cached;
          const page = await stripe.paymentIntents.list({
            customer,
            created: { gte: createdGte },
            limit: 100,
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          });
          pageCache.set(cacheKey, page);
          return page;
        };

        for (const p of priced) {
          let inFlight: InFlightDecision;
          try {
            inFlight = await scanForInFlightInvoicePayment({
              invoiceId: p.invoice.id,
              crmCustomerId: payerId,
              customerIds,
              createdGte,
              invoiceStampIntentId: p.invoice.stripe_payment_intent_id ?? null,
              listPage,
              readRecordedIntentIds: async (intentIds) => {
                const { data: booked, error: bookedErr } = await supabase
                  .from("payments")
                  .select("stripe_payment_intent_id, invoice_id")
                  .eq("company_id", companyId)
                  .in("stripe_payment_intent_id", intentIds);
                if (bookedErr) throw bookedErr;
                return (booked ?? [])
                  .filter((row: { invoice_id: string | null }) => row.invoice_id === p.invoice.id || row.invoice_id === null)
                  .map((row: { stripe_payment_intent_id: string | null }) => row.stripe_payment_intent_id)
                  .filter((id: string | null): id is string => !!id);
              },
            });
          } catch (lookupErr) {
            console.error("[manage-invoices] collect_payment: in-flight payment lookup failed; charge not attempted", {
              companyId,
              invoiceId: p.invoice.id,
              error: lookupErr,
            });
            const refusal = inFlightChargeRefusal({ kind: "unknown" }, p.invoice.invoice_number);
            return new Response(JSON.stringify({ error: refusal.error, code: refusal.code }), {
              status: refusal.status,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
          if (inFlight.kind !== "clear") {
            const refusal = inFlightChargeRefusal(inFlight, p.invoice.invoice_number);
            return new Response(JSON.stringify({
              error: refusal.error,
              code: refusal.code,
              ...(inFlight.kind === "in_flight" ? { payment_intent_id: inFlight.intentId } : {}),
            }), {
              status: refusal.status,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
        }
        return null;
      };

      // ── 1. Charge a payment method already on file ──
      if (isSaved) {
        const inFlightRefusal = await refuseIfAnyAllocationInFlight([savedPm!.stripe_customer_id]);
        if (inFlightRefusal) return inFlightRefusal;

        const savedAllocMeta = batchAllocationMetadata(
          priced.map((p) => ({ invoiceId: p.invoice.id, cents: p.amount_cents })),
        );

        const issued = await issueDraftsForCharge(drafts);
        let paymentIntent: Stripe.PaymentIntent;
        try {
          paymentIntent = await stripe.paymentIntents.create({
            amount: totalCents,
            currency: invRows[0].currency || "usd",
            customer: savedPm!.stripe_customer_id,
            payment_method: savedPm!.stripe_payment_method_id,
            off_session: true,
            confirm: true,
            description: priced.length === 1
              ? `Invoice #${priced[0].invoice.invoice_number ?? priced[0].invoice.id.slice(0, 6)}`
              : `Payment across ${priced.length} invoices`,
            // IP-57: carry compact allocation metadata + source so clearing
            // saved-method bank debits block duplicate charges on these exact
            // invoices and stripe-webhook credits each allocation on settlement.
            metadata: {
              type: "invoice_payment_batch",
              source: "collect_payment_saved",
              company_id: companyId,
              customer_id: payerId,
              payment_type: savedPm!.payment_type,
              base_amount_cents: String(baseCents),
              surcharge_cents: String(surchargeCents),
              surcharge_invoice_id: surchargeCents > 0 ? priced[0].invoice.id : "",
              surcharge_label: feeDescription,
              ...savedAllocMeta,
            },
          }, {
            // A retried request (network timeout, double submit) must not charge
            // the card twice. Keyed on the exact allocation set, so a genuine
            // second payment for a different amount still goes through — and a
            // repeat of the SAME amount would fail the balance check above
            // anyway, since the first one already reduced it.
            idempotencyKey:
              `inv-pay-saved-${savedPm!.id}-${baseCents}-${surchargeCents}-${priced.map((p) => p.invoice.id).sort().join("-").slice(0, 128)}`,
          });
        } catch (chargeErr) {
          if (chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { error: chargeErr })) {
            await releaseIssuedDrafts(issued);
          }
          throw chargeErr;
        }
        // A saved bank account answers "processing" and settles asynchronously
        // in stripe-webhook, so its drafts stay issued. Only a charge that moved
        // nothing gives them back.
        if (chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { status: paymentIntent.status })) {
          await releaseIssuedDrafts(issued);
        }

        if (paymentIntent.status === "processing") {
          return new Response(
            JSON.stringify({
              success: true,
              settled: false,
              processing: true,
              status: "processing",
              amount_cents: totalCents,
              payment_intent_id: paymentIntent.id,
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        if (paymentIntent.status !== "succeeded") {
          return new Response(
            JSON.stringify({
              success: false,
              status: paymentIntent.status,
              error: `Payment ${paymentIntent.status.replace(/_/g, " ")}`,
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        await settle({
          methodEnum: savedPm!.payment_type === "card" ? "card" : "ach",
          noteText: note || `${savedPm!.brand || savedPm!.payment_type} •••• ${savedPm!.last4 || "----"}`,
          paymentIntentId: paymentIntent.id,
        });

        return new Response(
          JSON.stringify({
            success: true,
            settled: true,
            amount_cents: totalCents,
            payment_intent_id: paymentIntent.id,
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      // ── 2. Record a payment taken outside Stripe (cash, check, Zelle, …) ──
      if (!isCheckout) {
        const record = RECORD_METHODS[method];
        await settle({
          methodEnum: record.enum,
          noteText: note || `Manual payment via ${record.label}`,
        });

        return new Response(
          JSON.stringify({ success: true, settled: true, amount_cents: totalCents }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      // ── 3. Stripe Checkout — card details are entered on Stripe, never here ──
      const { data: payer, error: payerErr } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", payerId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (payerErr) {
        console.error("[manage-invoices] Could not read the payer; no checkout was created", { companyId, error: payerErr });
        throw new Error("Could not read the payer; no checkout was created");
      }

      let payerStripeId: string | undefined;
      if (payer?.email) {
        const existingCustomers = await stripe.customers.list({ email: payer.email, limit: 1 });
        payerStripeId = existingCustomers.data.length > 0
          ? existingCustomers.data[0].id
          : (await stripe.customers.create({ email: payer.email, name: payer.name || undefined })).id;
      }

      // IP-11. The link's PaymentIntent must sit on a Stripe customer that
      // auto_charge lists, or Charge ACH cannot see this payment while it
      // clears and debits the customer a second time. A payer without an email
      // used to pay as a Checkout guest, on no Stripe customer at all. Such a
      // payer now gets the Stripe customer already on one of these invoices,
      // or a new one. Whichever it is goes on every invoice here that has none,
      // before the link exists, so a failed write creates no link.
      const sessionStripeId = payerStripeId ??
        priced.map((p) => p.invoice.stripe_customer_id as string | null).find((id) => !!id) ??
        (await stripe.customers.create({ name: payer?.name || undefined, metadata: { crm_customer_id: payerId } })).id;
      const unstampedIds = priced.filter((p) => !p.invoice.stripe_customer_id).map((p) => p.invoice.id);
      if (unstampedIds.length > 0) {
        const { error: stampErr } = await supabase
          .from("invoices")
          .update({ stripe_customer_id: sessionStripeId })
          .eq("company_id", companyId)
          .in("id", unstampedIds)
          .is("stripe_customer_id", null);
        if (stampErr) {
          console.error("[manage-invoices] Could not record the payer's Stripe customer; no checkout was created", { companyId, error: stampErr });
          throw new Error("Could not prepare this payment; no checkout was created");
        }
      }

      // Stripe caps a metadata VALUE at 500 characters but allows 50 keys, so
      // the allocation list is chunked across alloc_0…alloc_n rather than
      // truncated. The webhook is the only thing that knows how to split the
      // money back out across invoices, and a dropped entry is a lost payment.
      const allocMeta = batchAllocationMetadata(
        priced.map((p) => ({ invoiceId: p.invoice.id, cents: p.amount_cents })),
      );

      // appUrl(), never the request. This was `body.origin || Origin header || ""`,
      // and the link it builds carries the customer's 90-day portal token -- the
      // entire authentication for their invoices and card/ACH payment surface.
      // An office user could post {origin: "https://anything"} and the platform's
      // own branded email delivered that credential to a host we do not control;
      // a caller with no Origin header mailed a relative, dead link and the
      // invoice still flipped to sent. The product has exactly one origin.
      const origin = appUrl();
      const firstInvoice = priced[0].invoice;
      const returnPath = `/invoices/${firstInvoice.id}`;

      // IP-57: refuse before issuing drafts or opening a Checkout session if
      // any allocated invoice already has a payment clearing or settled-unbooked.
      const checkoutInFlightRefusal = await refuseIfAnyAllocationInFlight(
        [sessionStripeId],
        payer?.email ?? null,
      );
      if (checkoutInFlightRefusal) return checkoutInFlightRefusal;

      // The session URL stays payable for up to 24 hours and writes nothing to
      // the invoice until the webhook, so its drafts are issued first and stay
      // issued once the URL has been handed back.
      const issued = await issueDraftsForCharge(drafts);
      let session: Stripe.Checkout.Session;
      try {
        session = await stripe.checkout.sessions.create({
          customer: sessionStripeId,
          line_items: [
            ...priced.map((p) => ({
              price_data: {
                currency: "usd",
                unit_amount: p.amount_cents,
                product_data: {
                  name: `Invoice #${p.invoice.invoice_number ?? p.invoice.id.slice(0, 6).toUpperCase()}`,
                  description:
                    p.amount_cents < (p.invoice.amount_due || 0) - (p.invoice.amount_paid || 0)
                      ? "Partial payment"
                      : "Payment in full",
                },
              },
              quantity: 1,
            })),
            ...(surchargeCents > 0
              ? [{
                price_data: {
                  currency: "usd",
                  unit_amount: surchargeCents,
                  product_data: {
                    name: feeDescription,
                    description: "Avoid this fee by paying with a bank account (ACH).",
                  },
                },
                quantity: 1,
              }]
              : []),
          ],
          mode: "payment",
          payment_method_types: method === "ach" ? ["us_bank_account"] : ["card"],
          payment_intent_data: {
            // IP-11. The session's metadata never reaches its PaymentIntent, and
            // the intent is what auto_charge lists before Charge Card or Charge
            // ACH. With the type, the customer and the same allocation list the
            // webhook credits the session by, a link payment still clearing, or
            // succeeded and not yet booked, refuses a second charge on the
            // invoices it pays. It must not name a single invoice the way the
            // session's metadata does: stripe-webhook's PaymentIntent handler
            // credits an intent that does, and the session handler already
            // credits this money.
            metadata: {
              type: "invoice_payment_batch",
              customer_id: payerId,
              base_amount_cents: String(baseCents),
              surcharge_cents: String(surchargeCents),
              ...allocMeta,
            },
            // Keeping the method on file is opt-in per charge.
            // `setup_future_usage` is what makes Stripe retain it; the webhook
            // copies it into customer_payment_methods once the charge succeeds.
            // Only for a payer found by email, as before: the wallet actions
            // find a saved method's customer by email.
            ...(save_payment_method && payerStripeId ? { setup_future_usage: "off_session" as const } : {}),
          },
          success_url: `${origin}${returnPath}?payment=success`,
          cancel_url: `${origin}${returnPath}/collect-payment`,
          metadata: {
            type: "invoice_payment_batch",
            company_id: companyId,
            save_pm: save_payment_method && payerStripeId ? "1" : "",
            customer_id: payerId,
            invoice_id: firstInvoice.id,
            base_amount_cents: String(baseCents),
            surcharge_cents: String(surchargeCents),
            surcharge_invoice_id: surchargeCents > 0 ? firstInvoice.id : "",
            surcharge_label: feeDescription,
            ...allocMeta,
          },
        }, {
          idempotencyKey:
            `inv-pay-${firstInvoice.id}-${baseCents}-${surchargeCents}-${method}-${save_payment_method ? "save" : "nosave"}-${userId}`,
        });
      } catch (sessionErr) {
        if (chargeAttemptLeftNoMoneyInFlight("checkout_session", { error: sessionErr })) {
          await releaseIssuedDrafts(issued);
        }
        throw sessionErr;
      }

      return new Response(
        JSON.stringify({ success: true, settled: false, url: session.url, amount_cents: totalCents }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // ── CREATE SUBSCRIPTION (admin enrolls client) ──
    if (action === "create_subscription") {
      const { customer_id, location_id, price_override } = body;
      if (!customer_id || !location_id) throw new Error("customer_id and location_id required");

      // Get location service_cost. customer_id is read so a property belonging
      // to another client is refused: the enrollment row would otherwise tie
      // this customer's billing to someone else's pool.
      const { data: location, error: locationErr } = await supabase
        .from("locations")
        .select("service_cost, name, address, customer_id")
        .eq("id", location_id)
        .eq("company_id", companyId)
        .single();
      if (locationErr && locationErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this property's service cost; no subscription was created", { companyId, error: locationErr });
        throw new Error("Could not read this property's service cost; no subscription was created");
      }
      if (!location) throw new Error("Location not found");
      if (location.customer_id !== customer_id) {
        return new Response(JSON.stringify({ error: "This property belongs to a different client." }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // price_override arrives in DOLLARS; locations.service_cost is stored in CENTS.
      const overrideCents = (typeof price_override === "number" && price_override > 0)
        ? Math.round(price_override * 100)
        : null;
      const amountCents = overrideCents ?? location.service_cost;
      if (!amountCents || amountCents <= 0) {
        throw new Error("No price specified and location has no service cost set.");
      }

      // If a price_override was provided, update the location's service_cost (cents).
      if (overrideCents !== null && overrideCents !== location.service_cost) {
        const { error: serviceCostErr } = await supabase
          .from("locations")
          .update({ service_cost: overrideCents })
          .eq("id", location_id)
          .eq("company_id", companyId);
        if (serviceCostErr) {
          console.error("[manage-invoices] create_subscription: the new monthly price was not saved", { companyId, location_id, error: serviceCostErr });
          throw new Error("Could not save the new monthly price; no subscription was started");
        }
      }

      const { data: customer, error: customerErr } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customer_id)
        .eq("company_id", companyId)
        .single();
      if (customerErr && customerErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this customer; no subscription was created", { companyId, error: customerErr });
        throw new Error("Could not read this customer; no subscription was created");
      }
      if (!customer) throw new Error("Customer not found");

      // Find or create Stripe customer
      let stripeCustomerId: string;
      if (customer.email) {
        const existing = await stripe.customers.list({ email: customer.email, limit: 1 });
        stripeCustomerId = existing.data.length > 0
          ? existing.data[0].id
          : (await stripe.customers.create({ name: customer.name, email: customer.email })).id;
      } else {
        stripeCustomerId = (await stripe.customers.create({ name: customer.name })).id;
      }

      // Check if client has a saved payment method
      const { data: savedMethods, error: savedMethodsErr } = await supabase
        .from("customer_payment_methods")
        .select("*")
        .eq("customer_id", customer_id)
        .eq("company_id", companyId)
        .eq("autopay_enabled", true)
        .limit(1);
      if (savedMethodsErr) {
        console.error("[manage-invoices] Could not read this customer's saved payment methods; no subscription was created", { companyId, error: savedMethodsErr });
        throw new Error("Could not read this customer's saved payment methods; no subscription was created");
      }

      const hasSavedMethod = savedMethods && savedMethods.length > 0;

      const priceId = await monthlyServicePriceId({
        locationId: location_id,
        amountCents,
        label: location.name || location.address,
      });

      // Carried on the subscription itself, and on a Checkout session below:
      // the webhook records a Checkout enrollment from it, for the tenant
      // Stripe stamps on the event, and only when it names that tenant.
      const inviteMetadata = {
        type: SUBSCRIPTION_INVITE_TYPE,
        company_id: companyId,
        customer_id,
        location_id,
        amount_cents: String(amountCents),
      };

      if (hasSavedMethod) {
        // Set default payment method on Stripe customer
        await stripe.customers.update(stripeCustomerId, {
          invoice_settings: { default_payment_method: savedMethods[0].stripe_payment_method_id },
        });

        // Create subscription directly. No Checkout session means no Checkout
        // event, so this action is the one writer of this enrollment's row.
        const subscription = await stripe.subscriptions.create({
          customer: stripeCustomerId,
          items: [{ price: priceId }],
          default_payment_method: savedMethods[0].stripe_payment_method_id,
          metadata: inviteMetadata,
        });

        // Save to our DB. See toSubStatus in _shared/subscription-enrollment.ts:
        // a freshly created subscription commonly comes back "incomplete", and
        // passing that through was a 22P02 that threw away this whole row — a
        // subscription billing monthly at Stripe and invisible in the CRM. The
        // period comes off the items (basil), and never throws.
        const fields = enrollmentFields(subscription, amountCents);
        if (!toSubStatus(subscription.status)) {
          console.error("[manage-invoices] unmapped Stripe subscription status; recording as past_due", {
            companyId, subscriptionId: subscription.id, stripeStatus: subscription.status,
          });
        }
        const { error: subInsertErr } = await supabase.from("customer_subscriptions").insert({
          company_id: companyId,
          customer_id,
          // customer_subscriptions stores property_id too.
          property_id: location_id,
          stripe_subscription_id: subscription.id,
          stripe_customer_id: stripeCustomerId,
          status: fields.status,
          amount: fields.amount,
          interval: fields.interval,
          stripe_price_id: fields.stripe_price_id,
          current_period_start: fields.current_period_start,
          current_period_end: fields.current_period_end,
        });
        // The customer is now being billed monthly by Stripe. If that fact did
        // not reach our books, saying "success" is a lie with a price on it.
        if (subInsertErr) {
          console.error("[manage-invoices] subscription created at Stripe but NOT recorded", {
            companyId, customerId: customer_id, subscriptionId: subscription.id, error: subInsertErr,
          });
          throw new Error(
            `Subscription ${subscription.id} was created at Stripe but could not be saved: ${describeError(subInsertErr)}`,
          );
        }

        return new Response(JSON.stringify({ success: true, subscription_id: subscription.id }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      } else {
        // No saved payment method — create a Checkout Session in subscription
        // mode. The webhook records the enrollment when it completes, so the
        // return URL carries no ids for this page to act on, and it is built
        // from appUrl(), never the request's Origin.
        const session = await stripe.checkout.sessions.create({
          customer: stripeCustomerId,
          mode: "subscription",
          line_items: [{ price: priceId, quantity: 1 }],
          success_url: `${appUrl()}/payments?tab=subscriptions&sub_checkout=complete`,
          cancel_url: `${appUrl()}/payments?tab=subscriptions`,
          metadata: inviteMetadata,
          subscription_data: { metadata: inviteMetadata },
        });

        return new Response(JSON.stringify({ success: true, checkout_url: session.url }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // ── CREATE SUBSCRIPTION CHECKOUT LINK (for client self-enrollment) ──
    if (action === "create_subscription_link") {
      const { customer_id, location_id, price_override } = body;
      if (!customer_id || !location_id) throw new Error("customer_id and location_id required");

      // customer_id is read so a property belonging to another client is
      // refused; see create_subscription.
      const { data: location, error: locationErr } = await supabase
        .from("locations")
        .select("service_cost, name, address, customer_id")
        .eq("id", location_id)
        .eq("company_id", companyId)
        .single();
      if (locationErr && locationErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this property's service cost; no autopay link was created", { companyId, error: locationErr });
        throw new Error("Could not read this property's service cost; no autopay link was created");
      }
      if (!location) throw new Error("Location not found");
      if (location.customer_id !== customer_id) {
        return new Response(JSON.stringify({ error: "This property belongs to a different client." }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // price_override arrives in DOLLARS; locations.service_cost is stored in CENTS.
      const overrideCents = (typeof price_override === "number" && price_override > 0)
        ? Math.round(price_override * 100)
        : null;
      const amountCents = overrideCents ?? location.service_cost;
      if (!amountCents || amountCents <= 0) {
        throw new Error("No price specified and location has no service cost set.");
      }

      // If a price_override was provided, update the location's service_cost (cents).
      if (overrideCents !== null && overrideCents !== location.service_cost) {
        const { error: serviceCostErr } = await supabase
          .from("locations")
          .update({ service_cost: overrideCents })
          .eq("id", location_id)
          .eq("company_id", companyId);
        if (serviceCostErr) {
          console.error("[manage-invoices] create_subscription_link: the new monthly price was not saved", { companyId, location_id, error: serviceCostErr });
          throw new Error("Could not save the new monthly price; no subscription was started");
        }
      }

      const { data: customer, error: customerErr } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customer_id)
        .eq("company_id", companyId)
        .single();
      if (customerErr && customerErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this customer; no autopay link was created", { companyId, error: customerErr });
        throw new Error("Could not read this customer; no autopay link was created");
      }
      if (!customer) throw new Error("Customer not found");

      let stripeCustomerId: string;
      if (customer.email) {
        const existing = await stripe.customers.list({ email: customer.email, limit: 1 });
        stripeCustomerId = existing.data.length > 0
          ? existing.data[0].id
          : (await stripe.customers.create({ name: customer.name, email: customer.email })).id;
      } else {
        stripeCustomerId = (await stripe.customers.create({ name: customer.name })).id;
      }

      const priceId = await monthlyServicePriceId({
        locationId: location_id,
        amountCents,
        label: location.name || location.address,
      });

      // The homeowner opens this link, so the enrollment is recorded by the
      // webhook from this metadata, never by a page they land on. It used to
      // return to the office-only /payments page, which only a signed-in office
      // user could open, and that page was the only thing that ever recorded
      // an enrollment (IP-06). The subscription carries the same tags.
      const inviteMetadata = {
        type: SUBSCRIPTION_INVITE_TYPE,
        company_id: companyId,
        customer_id,
        location_id,
        amount_cents: String(amountCents),
      };
      const session = await stripe.checkout.sessions.create({
        customer: stripeCustomerId,
        mode: "subscription",
        // Force ACH for recurring service to avoid card processing fees on every cycle.
        payment_method_types: ["us_bank_account"],
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${appUrl()}/enrollment-complete`,
        cancel_url: `${appUrl()}/enrollment-complete?cancelled=1`,
        metadata: inviteMetadata,
        subscription_data: { metadata: inviteMetadata },
      });

      return new Response(JSON.stringify({ checkout_url: session.url }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── CREATE LEAD AUTOPAY LINK (one-click subscription enrollment for a lead) ──
    if (action === "create_lead_autopay_link") {
      const { lead_id, items, ach_discount_pct: rawDiscount, payment_options: rawOptions } = body as {
        lead_id: string;
        items: Array<{ name: string; unit_amount: number; quantity?: number; interval?: "day" | "week" | "month" | "year" }>;
        ach_discount_pct?: number;
        payment_options?: "both" | "card" | "ach";
      };
      if (!lead_id) throw new Error("lead_id required");
      if (!Array.isArray(items) || items.length === 0) throw new Error("items required");
      for (const it of items) {
        if (!it.name || typeof it.unit_amount !== "number" || it.unit_amount <= 0) {
          throw new Error("Each item needs a name and unit_amount > 0");
        }
      }
      // The default was `?? 2`: a caller that omitted ach_discount_pct got a 2%
      // ACH discount nobody configured, for the LIFE of the subscription this
      // link creates. It errs toward under-charging rather than over-charging,
      // which is why it went unnoticed, but it is the same defect shape as the
      // `cc_surcharge_pct ?? 3` fallbacks already removed from this file: a
      // money percentage falling back to a hardcoded NON-ZERO default. The only
      // defensible default for a discount nobody asked for is none.
      const achDiscountPct = Math.max(0, Math.min(50, Number(rawDiscount ?? 0) || 0));
      const paymentOptions: "both" | "card" | "ach" =
        rawOptions === "card" || rawOptions === "ach" ? rawOptions : "both";

      const { data: lead, error: leadErr } = await supabase
        .from("customers")
        .select("id, name, email")
        .eq("id", lead_id)
        .eq("company_id", companyId)
        .single();
      if (leadErr || !lead) throw new Error("Lead not found");

      // Nacha: every ACH debit authorization (mandate) must be delivered to the
      // customer. Stripe emails the mandate copy automatically, but only when the
      // Customer object carries a billing email — so require one for bank debit.
      const leadEmail = (lead.email || "").trim();
      if (paymentOptions !== "card" && !leadEmail) {
        throw new Error(
          "A billing email is required for bank (ACH) enrollment — the customer must receive a copy of their debit authorization. Add an email to this client, or choose Card only.",
        );
      }

      let stripeCustomerId: string;
      if (leadEmail) {
        const existing = await stripe.customers.list({ email: leadEmail, limit: 1 });
        if (existing.data.length > 0) {
          stripeCustomerId = existing.data[0].id;
          // Keep the billing email populated so Stripe can deliver the mandate copy.
          if (!existing.data[0].email) {
            await stripe.customers.update(stripeCustomerId, { email: leadEmail });
          }
        } else {
          stripeCustomerId = (
            await stripe.customers.create({ name: lead.name, email: leadEmail, metadata: { lead_id } })
          ).id;
        }
      } else {
        stripeCustomerId = (await stripe.customers.create({ name: lead.name, metadata: { lead_id } })).id;
      }

      // Build one set of prices at full price (card) and, when ACH is offered,
      // a discounted set of prices for bank-debit enrollment.
      const cardLineItems = [] as Array<{ price: string; quantity: number }>;
      const achLineItems = [] as Array<{ price: string; quantity: number }>;
      let cardTotal = 0;
      let achTotal = 0;

      for (const it of items) {
        const qty = it.quantity && it.quantity > 0 ? it.quantity : 1;
        const product = await stripe.products.create({ name: it.name, metadata: { lead_id } });
        const fullCents = Math.round(it.unit_amount * 100);
        const discountedCents = Math.max(1, Math.round(fullCents * (1 - achDiscountPct / 100)));
        cardTotal += (fullCents * qty) / 100;
        achTotal += (discountedCents * qty) / 100;

        if (paymentOptions !== "ach") {
          const price = await stripe.prices.create({
            product: product.id,
            unit_amount: fullCents,
            currency: "usd",
            recurring: { interval: it.interval || "month" },
          });
          cardLineItems.push({ price: price.id, quantity: qty });
        }
        if (paymentOptions !== "card") {
          const achPrice = await stripe.prices.create({
            product: product.id,
            unit_amount: achDiscountPct > 0 ? discountedCents : fullCents,
            currency: "usd",
            recurring: { interval: it.interval || "month" },
            nickname: achDiscountPct > 0 ? `Bank debit (${achDiscountPct}% off)` : undefined,
          });
          achLineItems.push({ price: achPrice.id, quantity: qty });
        }
      }

      // Legacy host, hard-coded; see ../_shared/app-url.ts. Base for the
      // Stripe success_url / cancel_url built just below.
      const origin = req.headers.get("origin") || appUrl();
      const hostedConfirmation = {
        type: "hosted_confirmation" as const,
        hosted_confirmation: {
          custom_message:
            "You're all set! Your autopay enrollment is confirmed and a receipt is on its way to your email. Thank you for choosing us — no further action is needed.",
        },
      };

      const makeLink = async (
        lineItems: Array<{ price: string; quantity: number }>,
        method: "card" | "us_bank_account",
      ) => {
        try {
          const link = await stripe.paymentLinks.create({
            line_items: lineItems,
            payment_method_types: [method],
            metadata: { type: "lead_autopay", lead_id, payment_method: method },
            subscription_data: { metadata: { type: "lead_autopay", lead_id, payment_method: method } },
            after_completion: hostedConfirmation,
          });
          return link.url as string;
        } catch (linkErr) {
          console.error("[manage-invoices] payment link failed, falling back to session", linkErr);
          const session = await stripe.checkout.sessions.create({
            customer: stripeCustomerId,
            mode: "subscription",
            payment_method_types: [method],
            line_items: lineItems,
            success_url: `${origin}/lead/${lead_id}?autopay=success`,
            cancel_url: `${origin}/lead/${lead_id}?autopay=cancelled`,
            metadata: { type: "lead_autopay", lead_id, payment_method: method },
            subscription_data: { metadata: { type: "lead_autopay", lead_id, payment_method: method } },
          });
          return session.url as string;
        }
      };

      const cardUrl = paymentOptions !== "ach" ? await makeLink(cardLineItems, "card") : null;
      const achUrl = paymentOptions !== "card" ? await makeLink(achLineItems, "us_bank_account") : null;

      return new Response(
        JSON.stringify({
          checkout_url: cardUrl || achUrl,
          card_checkout_url: cardUrl,
          ach_checkout_url: achUrl,
          card_total: Number(cardTotal.toFixed(2)),
          ach_total: Number(achTotal.toFixed(2)),
          ach_discount_pct: achDiscountPct,
          payment_options: paymentOptions,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }


    // ── SAVE SUBSCRIPTION RESULT (after checkout success) ──
    //
    // No Checkout session created since the webhook began recording
    // enrollments returns here: those carry metadata.type subscription_invite
    // and are recorded by stripe-webhook for the tenant on the event. This
    // stays only for sessions created before that (a Checkout session lives 24
    // hours), which carry no such metadata and which the webhook ignores, so
    // there is still exactly one writer for each. It can be removed after that.
    if (action === "save_subscription_result") {
      const { customer_id, location_id } = body;
      if (!customer_id || !location_id) throw new Error("customer_id and location_id required");

      const { data: customer, error: customerErr } = await supabase
        .from("customers")
        .select("email")
        .eq("id", customer_id)
        .eq("company_id", companyId)
        .single();
      if (customerErr && customerErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this customer; the subscription result was not saved", { companyId, error: customerErr });
        throw new Error("Could not read this customer; the subscription result was not saved");
      }
      if (!customer?.email) throw new Error("Customer email not found");

      const customers = await stripe.customers.list({ email: customer.email, limit: 1 });
      if (customers.data.length === 0) throw new Error("Stripe customer not found");
      const stripeCustomerId = customers.data[0].id;

      // Get latest active subscription
      const subs = await stripe.subscriptions.list({
        customer: stripeCustomerId,
        status: "active",
        limit: 5,
      });

      // Find subscription for this location
      let sub = subs.data.find((s: any) => s.metadata?.location_id === location_id);
      if (!sub && subs.data.length > 0) sub = subs.data[0]; // fallback to latest
      if (!sub) throw new Error("No active subscription found");

      // Check if already saved
      const { data: existing, error: existingErr } = await supabase
        .from("customer_subscriptions")
        .select("id")
        .eq("stripe_subscription_id", sub.id)
        .eq("company_id", companyId)
        .limit(1);
      // An empty array is the signal to insert, so a swallowed error inserts a
      // duplicate subscription row for a subscription that is already linked —
      // and the office screens then show the customer billed twice. Bail out
      // instead: the Stripe subscription exists either way, and re-running this
      // action once the read works will link it exactly once.
      if (existingErr) {
        console.error("[manage-invoices] subscription dedup check failed", { companyId, subId: sub.id, error: existingErr });
        throw new Error("Could not verify whether this subscription is already linked");
      }

      if (!existing || existing.length === 0) {
        // Mapped, not passed through — see toSubStatus.
        const mappedStatus = toSubStatus(sub.status);
        if (!mappedStatus) {
          console.error("[manage-invoices] unmapped Stripe subscription status; recording as past_due", {
            companyId, subscriptionId: sub.id, stripeStatus: sub.status,
          });
        }
        const { error: linkErr } = await supabase.from("customer_subscriptions").insert({
          company_id: companyId,
          customer_id,
          // property_id, as above -- there is no location_id column here.
          property_id: location_id,
          stripe_subscription_id: sub.id,
          stripe_customer_id: stripeCustomerId,
          stripe_price_id: sub.items.data[0]?.price?.id || null,
          status: mappedStatus ?? "past_due",
          amount: sub.items.data[0]?.price?.unit_amount || 0,
          // Off the items under the basil API; the old top-level read threw
          // RangeError here, before the row or the payment method was saved.
          current_period_start: subscriptionPeriod(sub).start,
          current_period_end: subscriptionPeriod(sub).end,
        });
        if (linkErr) {
          console.error("[manage-invoices] failed to link Stripe subscription", {
            companyId, subscriptionId: sub.id, error: linkErr,
          });
          throw new Error(`Could not link subscription ${sub.id}: ${describeError(linkErr)}`);
        }
      }

      // Also save payment method if not already saved
      const defaultPm = (customers.data[0] as any).invoice_settings?.default_payment_method;
      if (defaultPm) {
        const pmId = typeof defaultPm === "string" ? defaultPm : defaultPm.id;
        const { data: existingPm, error: existingPmErr } = await supabase
          .from("customer_payment_methods")
          .select("id")
          .eq("stripe_payment_method_id", pmId)
          .eq("company_id", companyId)
          .limit(1);
        // Same shape, worse consequence: a duplicated payment-method row can be
        // picked up independently by autopay. Skip the save rather than risk it
        // — the card is still on the Stripe customer and re-syncs next time.
        if (existingPmErr) {
          console.error("[manage-invoices] payment-method dedup check failed; not saving", { companyId, pmId, error: existingPmErr });
        } else if (!existingPm || existingPm.length === 0) {
          const pm = await stripe.paymentMethods.retrieve(pmId);
          await supabase.from("customer_payment_methods").insert({
            company_id: companyId,
            customer_id,
            stripe_customer_id: stripeCustomerId,
            stripe_payment_method_id: pmId,
            payment_type: pm.type,
            brand: pm.card?.brand || (pm as any).us_bank_account?.bank_name || null,
            last4: pm.card?.last4 || (pm as any).us_bank_account?.last4 || null,
            exp_month: pm.card?.exp_month || null,
            exp_year: pm.card?.exp_year || null,
            is_default: true,
            autopay_enabled: true,
          });
        }
      }

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── LIST SUBSCRIPTIONS ──
    if (action === "list_subscriptions") {
      const { data: subs, error: listErr } = await supabase
        .from("customer_subscriptions")
        .select("*, customers(name, email), locations(name, address, service_cost)")
        .eq("company_id", companyId)
        .order("created_at", { ascending: false });
      if (listErr) throw listErr;

      return new Response(JSON.stringify({ subscriptions: subs || [] }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SYNC SUBSCRIPTION STATUS ──
    if (action === "sync_subscription") {
      const { subscription_id } = body;
      if (!subscription_id) throw new Error("subscription_id required");

      const { data: sub, error: subErr } = await supabase
        .from("customer_subscriptions")
        .select("stripe_subscription_id")
        .eq("id", subscription_id)
        .eq("company_id", companyId)
        .single();
      if (subErr && subErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this subscription; it was not synced", { companyId, error: subErr });
        throw new Error("Could not read this subscription; it was not synced");
      }
      if (!sub) throw new Error("Subscription not found");

      const stripeSub = await stripe.subscriptions.retrieve(sub.stripe_subscription_id);
      // Mapped, not passed through — see toSubStatus. "trialing" alone
      // was enough to make this whole UPDATE a 22P02, which meant the period
      // dates and canceled_at never synced either.
      const mappedStatus = toSubStatus(stripeSub.status);
      // An unrecognised status is left out rather than guessed: the dates still
      // sync, and the status keeps its last known-good value instead of one
      // this map invented.
      if (!mappedStatus) {
        console.error("[manage-invoices] unmapped Stripe subscription status; status left unchanged", {
          companyId, subscriptionId: stripeSub.id, stripeStatus: stripeSub.status,
        });
      }
      // The period is on the items under the basil API. Reading it off the
      // subscription threw RangeError, so no sync ever saved; a period Stripe
      // does not give is written as null rather than failing the sync.
      const period = subscriptionPeriod(stripeSub);
      const { error: syncErr } = await supabase
        .from("customer_subscriptions")
        .update({
          current_period_start: period.start,
          current_period_end: period.end,
          canceled_at: stripeSub.canceled_at ? new Date(stripeSub.canceled_at * 1000).toISOString() : null,
          ...(mappedStatus ? { status: mappedStatus } : {}),
        })
        .eq("id", subscription_id)
        .eq("company_id", companyId);
      if (syncErr) {
        console.error("[manage-invoices] subscription sync write failed", { companyId, subscription_id, error: syncErr });
        throw new Error(`Could not save the synced subscription: ${describeError(syncErr)}`);
      }

      return new Response(JSON.stringify({ status: mappedStatus ?? stripeSub.status, stripe_status: stripeSub.status }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── CANCEL SUBSCRIPTION ──
    if (action === "cancel_subscription") {
      const { subscription_id } = body;
      if (!subscription_id) throw new Error("subscription_id required");

      const { data: sub, error: subErr } = await supabase
        .from("customer_subscriptions")
        .select("stripe_subscription_id")
        .eq("id", subscription_id)
        .eq("company_id", companyId)
        .single();
      if (subErr && subErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this subscription; it was NOT cancelled", { companyId, error: subErr });
        throw new Error("Could not read this subscription; it was NOT cancelled");
      }
      if (!sub) throw new Error("Subscription not found");

      const canceled = await stripe.subscriptions.cancel(sub.stripe_subscription_id);

      // sub_status is British: (active, past_due, paused, cancelled). Stripe's
      // "canceled" was a 22P02 that rejected this UPDATE outright, so every
      // cancellation left the CRM showing the customer as still subscribed
      // while Stripe had already stopped billing. Mapped through
      // toSubStatus from the object Stripe actually returned, so the
      // spelling lives in exactly one place.
      const cancelStatus = toSubStatus(canceled.status) ?? "cancelled";
      const { error: cancelErr } = await supabase.from("customer_subscriptions").update({
        status: cancelStatus,
        canceled_at: canceled.canceled_at
          ? new Date(canceled.canceled_at * 1000).toISOString()
          : new Date().toISOString(),
      }).eq("id", subscription_id).eq("company_id", companyId);
      // Billing has already stopped at Stripe. Reporting success while the CRM
      // still shows an active subscription is how a customer gets chased for a
      // subscription they cancelled.
      if (cancelErr) {
        console.error("[manage-invoices] subscription cancelled at Stripe but NOT recorded", {
          companyId, subscription_id, stripeSubscriptionId: sub.stripe_subscription_id, error: cancelErr,
        });
        throw new Error(
          `Subscription was cancelled at Stripe but the change could not be saved: ${describeError(cancelErr)}`,
        );
      }

      return new Response(JSON.stringify({ success: true, status: cancelStatus }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── LIST AUTOPAY CUSTOMERS ──
    if (action === "list_autopay_customers") {
      const { data: methods, error: listErr } = await supabase
        .from("customer_payment_methods")
        .select("*, customers(name, email, phone)")
        .eq("company_id", companyId)
        .eq("autopay_enabled", true)
        .order("created_at", { ascending: false });
      if (listErr) throw listErr;

      return new Response(JSON.stringify({ autopay_customers: methods || [] }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── CREATE SETUP CHECKOUT (Stripe-hosted page for saving payment method) ──
    if (action === "create_setup_checkout") {
      const { customer_id, stripe_customer_id, payment_type } = body;
      if (!customer_id || !stripe_customer_id) {
        throw new Error("customer_id and stripe_customer_id required");
      }
      // customer_id is caller-supplied and is echoed into the Stripe session.
      await assertRowInTenant(caller, "customers", customer_id);

      // Legacy host, hard-coded; see ../_shared/app-url.ts. Base for the
      // Stripe success_url / cancel_url built just below.
      const origin = req.headers.get("origin") || appUrl();
      const paymentMethodTypes = payment_type === "us_bank_account"
        ? ["us_bank_account"]
        : ["card"];

      const session = await stripe.checkout.sessions.create({
        customer: stripe_customer_id,
        mode: "setup",
        payment_method_types: paymentMethodTypes,
        success_url: `${origin}/payments?tab=autopay&setup=success&customer_id=${customer_id}&stripe_customer_id=${stripe_customer_id}`,
        cancel_url: `${origin}/payments?tab=autopay`,
        metadata: { customer_id, autopay: "true" },
      });

      return new Response(JSON.stringify({ url: session.url }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SAVE SETUP CHECKOUT RESULT ──
    if (action === "save_setup_checkout_result") {
      const { customer_id, stripe_customer_id } = body;
      if (!customer_id || !stripe_customer_id) {
        throw new Error("customer_id and stripe_customer_id required");
      }
      // customer_id is caller-supplied and drives the writes below.
      await assertRowInTenant(caller, "customers", customer_id);

      // Get the latest payment method from the Stripe customer
      const paymentMethods = await stripe.paymentMethods.list({
        customer: stripe_customer_id,
        limit: 1,
      });

      if (paymentMethods.data.length === 0) {
        throw new Error("No payment method found on customer");
      }

      const pm = paymentMethods.data[0];

      // Set as default
      await stripe.customers.update(stripe_customer_id, {
        invoice_settings: { default_payment_method: pm.id },
      });

      // Clear other autopay for this customer
      await supabase
        .from("customer_payment_methods")
        .update({ is_default: false, autopay_enabled: false })
        .eq("customer_id", customer_id)
        .eq("company_id", companyId);

      const paymentType = pm.type;
      const brand = pm.card?.brand || (pm as any).us_bank_account?.bank_name || null;
      const last4 = pm.card?.last4 || (pm as any).us_bank_account?.last4 || null;

      const { data: saved, error: saveErr } = await supabase
        .from("customer_payment_methods")
        .insert({
          company_id: companyId,
          customer_id,
          stripe_customer_id,
          stripe_payment_method_id: pm.id,
          payment_type: paymentType,
          brand,
          last4,
          exp_month: pm.card?.exp_month || null,
          exp_year: pm.card?.exp_year || null,
          is_default: true,
          autopay_enabled: true,
        })
        .select()
        .single();
      if (saveErr) throw saveErr;

      return new Response(JSON.stringify({ payment_method: saved }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── GET CHARGE DETAIL ──
    if (action === "get_charge_detail") {
      // Uses the connected-account client from the outer scope: a charge and
      // its refund belong to the pool company's Stripe account, not ours.

      const { charge_id } = body;
      if (!charge_id) throw new Error("charge_id required");

      // Only the customer is expanded. Basil removed Charge.invoice, and asking
      // Stripe to expand it made this action fail for every charge, so the page
      // read "Payment not found" (IP-17).
      const charge = await stripe.charges.retrieve(charge_id, {
        expand: ["customer"],
      });

      const customer = charge.customer as Stripe.Customer | null;
      const pmd = charge.payment_method_details;

      // The CRM invoice the charge paid, which the page opens by its id.
      const linked = await crmInvoiceForCharge(charge);

      // Build billing address
      let billingAddress: string | null = null;
      const addr = charge.billing_details?.address || customer?.address;
      if (addr) {
        const parts = [addr.line1, addr.line2, addr.city, addr.state, addr.postal_code, addr.country].filter(Boolean);
        billingAddress = parts.join(", ");
      }

      // Customer address from our DB
      let customerAddress: string | null = null;
      let customerPhone: string | null = null;
      if (customer?.email) {
        const { data: cust, error: custErr } = await supabase
          .from("customers")
          .select("address, city, state, zip, phone")
          .eq("email", customer.email)
          .eq("company_id", companyId)
          .maybeSingle();
        if (custErr) {
          console.error("[manage-invoices] customer-address lookup failed; the receipt shows no address", { companyId, error: custErr });
        }
        if (cust) {
          const addrParts = [cust.address, cust.city, cust.state, cust.zip].filter(Boolean);
          customerAddress = addrParts.join(", ");
          customerPhone = cust.phone;
        }
      }

      return new Response(JSON.stringify({
        charge: {
          id: charge.id,
          amount: charge.amount,
          amount_refunded: charge.amount_refunded,
          currency: charge.currency,
          status: charge.status,
          paid: charge.paid,
          refunded: charge.refunded,
          created: charge.created,
          customer_name: customer?.name || charge.billing_details?.name || null,
          customer_email: customer?.email || charge.receipt_email || null,
          customer_phone: customerPhone || charge.billing_details?.phone || customer?.phone || null,
          customer_address: customerAddress || billingAddress,
          payment_method_type: pmd?.type || null,
          card_brand: pmd?.card?.brand || null,
          card_last4: pmd?.card?.last4 || null,
          card_exp_month: pmd?.card?.exp_month || null,
          card_exp_year: pmd?.card?.exp_year || null,
          card_name: charge.billing_details?.name || null,
          description: charge.description,
          invoice_id: linked?.id ?? null,
          invoice_number: linked?.invoice_number != null ? String(linked.invoice_number) : null,
          receipt_url: charge.receipt_url,
          billing_address: billingAddress,
          metadata: charge.metadata || null,
        },
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Both refund paths converge here.
    //
    // Invoice-level truth is amount_paid, not any one charge: an invoice can be
    // settled by several payments, so "is this fully refunded" means "is any
    // cash still applied to it", not "is this particular Stripe charge fully
    // refunded". The old refund_charge decided it the second way, and could
    // call an invoice fully refunded while another charge still covered it.
    //
    // It applies a DELTA (_shared/refund-ledger.ts invoiceAfterRefund) by
    // compare-and-set on the totals it read, so a payment or a webhook refund
    // landing in between is re-read rather than overwritten. The fee share of a
    // surcharge booked onto the invoice comes off amount_due as well.
    //
    // XC-06 review. `refunding` is the ledger step of a payments row LINKED to
    // this invoice, which refund_charge has already moved. A hosted-invoice
    // payment on an invoice another route had already paid is booked linked
    // without ever raising amount_paid, so a refund of that duplicate would take
    // the other route's money off the invoice. What this invoice's ledger holds
    // beyond amount_paid goes back first (_shared/refund-ledger.ts
    // unappliedLedgerCents). The invoice is read BEFORE its ledger, inside the
    // loop: a refund landing in between shows in the ledger, and if it also
    // moved the invoice the compare-and-set below fails and reads both again.
    // A manual refund passes no step: its money was never in this invoice's
    // ledger. (refund_charge no longer matches an unlinked row's refund to an
    // invoice through Stripe at all; that refund is ledger-only, IP-17 review.)
    //
    // This write is never best-effort. Callers must let its error escape.
    const applyRefundToInvoice = async (
      invoiceId: string,
      delta: { paidDeltaCents: number; dueDeltaCents: number },
      refunding?: RefundStep,
    ): Promise<{
      amount_paid: number;
      amount_due: number;
      status: string;
      appliedBaseCents: number;
      customer_id: string | null;
      description: string | null;
    }> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { data: row, error: readErr } = await supabase
          .from("invoices")
          .select("id, customer_id, description, status, amount_due, amount_paid")
          .eq("id", invoiceId)
          .eq("company_id", companyId)
          .maybeSingle();
        if (readErr) throw readErr;
        if (!row) throw new Error(`Invoice ${invoiceId} was not found while recording a refund against it`);
        let netDelta = delta;
        if (refunding) {
          const { data: ledgerRows, error: ledgerRowsErr } = await supabase
            .from("payments")
            .select("id, amount_cents, net_cents, refunded_cents, status")
            .eq("company_id", companyId)
            .eq("invoice_id", invoiceId);
          if (ledgerRowsErr) throw ledgerRowsErr;
          const uncounted = unappliedLedgerCents(row.amount_paid, ledgerRows || [], refunding);
          netDelta = refundDeltaNetOfUnapplied(delta, uncounted);
          if (uncounted > 0) {
            console.log("[manage-invoices] refund first gives back money this invoice never counted (paid more than once)", {
              companyId,
              invoiceId,
              paymentRowId: refunding.rowId,
              uncounted_cents: uncounted,
              refund_paid_delta_cents: delta.paidDeltaCents,
              applied_paid_delta_cents: netDelta.paidDeltaCents,
            });
          }
        }
        const next = invoiceAfterRefund(row, netDelta);
        if (next.kind === "no_change") {
          return {
            amount_paid: row.amount_paid,
            amount_due: row.amount_due,
            status: row.status,
            appliedBaseCents: 0,
            customer_id: row.customer_id,
            description: row.description,
          };
        }
        const { data: written, error } = await supabase
          .from("invoices")
          .update({ amount_paid: next.amount_paid, amount_due: next.amount_due, status: next.status })
          .eq("id", invoiceId)
          .eq("company_id", companyId)
          .eq("amount_paid", row.amount_paid)
          .eq("amount_due", row.amount_due)
          .select("id");
        if (error) throw error;
        if (written && written.length > 0) {
          // paid_at is deliberately left alone: it records when the money came in,
          // which stayed true even after some of it went back out.
          return {
            amount_paid: next.amount_paid,
            amount_due: next.amount_due,
            status: next.status,
            appliedBaseCents: next.appliedBaseCents,
            customer_id: row.customer_id,
            description: row.description,
          };
        }
      }
      throw new Error(`Invoice ${invoiceId} kept changing while a refund was recorded against it; the refund is NOT on the invoice`);
    };

    // The manage-invoices twin of stripe-webhook's uncreditRefundedDeposit.
    //
    // A deposit invoice's payments row carries invoice_id and stripe_charge_id,
    // so the office can refund it from PaymentDetail. Only the webhook used to
    // take the refund back off quotes.deposit_paid_cents, and when this action
    // had recorded the refund first the webhook found nothing left to do. The
    // quote kept the refunded deposit, and the final invoice deducted money the
    // customer no longer had. Whichever writer moves the payments ledger now
    // un-credits the quote, with the same shared pick (EXACTLY ONE quote, or
    // nothing is written) and by what its own invoice write actually applied.
    //
    // It never throws: by the time it runs the refund is on the invoice, and a
    // failure here must not be reported as the refund going unrecorded.
    const uncreditRefundedDeposit = async (opts: {
      invoiceId: string;
      customerId: string | null;
      description: string | null;
      refundedCents: number;
      context: Record<string, unknown>;
    }): Promise<void> => {
      const { invoiceId, customerId, description, refundedCents, context } = opts;
      if (refundedCents <= 0 || !isDepositInvoiceDescription(description)) return;
      const where = { companyId, invoiceId, customerId, refundedCents, ...context };
      try {
        if (!customerId) {
          console.error("[manage-invoices] deposit refund: the invoice has no customer, so quotes.deposit_paid_cents was NOT decremented", where);
          return;
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const { data: quotes, error: quotesErr } = await supabase
            .from("quotes")
            .select("id, quote_number, deposit_paid_cents")
            .eq("company_id", companyId)
            .eq("customer_id", customerId);
          if (quotesErr) {
            console.error("[manage-invoices] deposit refund: could not read this customer's quotes, so quotes.deposit_paid_cents was NOT decremented", {
              ...where,
              error: quotesErr,
            });
            return;
          }
          const pick = pickRefundedDepositQuote((quotes || []) as RefundableQuote[], description, refundedCents);
          if (pick.kind !== "match") {
            console.error("[manage-invoices] deposit refund: the description does not name exactly one quote, so quotes.deposit_paid_cents was NOT decremented", {
              ...where,
              description,
              matchedQuoteIds: pick.kind === "ambiguous" || pick.kind === "no_match" ? pick.quoteIds : [],
            });
            return;
          }
          // Compare and set on the figure the pick was made from, so two refunds
          // against one customer's deposits cannot both write from the same read.
          const ledgerUpdate = supabase
            .from("quotes")
            .update({ deposit_paid_cents: pick.nextDepositPaidCents })
            .eq("id", pick.quote.id)
            .eq("company_id", companyId);
          if (pick.quote.deposit_paid_cents == null) {
            ledgerUpdate.is("deposit_paid_cents", null);
          } else {
            ledgerUpdate.eq("deposit_paid_cents", pick.quote.deposit_paid_cents);
          }
          const { data: rows, error: ledgerErr } = await ledgerUpdate.select("id, deposit_paid_cents");
          if (ledgerErr) {
            console.error("[manage-invoices] deposit refund: quotes.deposit_paid_cents was NOT decremented", {
              ...where,
              quoteId: pick.quote.id,
              error: ledgerErr,
            });
            return;
          }
          if (rows && rows.length > 0) {
            console.log(`[manage-invoices] quote ${pick.quote.id} deposit ledger decremented ${refundedCents} cents after a refund (now ${rows[0].deposit_paid_cents})`);
            return;
          }
        }
        console.error("[manage-invoices] deposit refund: the quote kept changing, so quotes.deposit_paid_cents was NOT decremented", where);
      } catch (e) {
        console.error("[manage-invoices] deposit refund: quotes.deposit_paid_cents was NOT decremented", { ...where, reason: describeError(e) });
      }
    };

    // ── REFUND CHARGE ──
    if (action === "refund_charge") {
      // Uses the connected-account client from the outer scope: a charge and
      // its refund belong to the pool company's Stripe account, not ours.

      const { charge_id, amount_cents, reason } = body;
      if (!charge_id) throw new Error("charge_id required");

      // OWNERSHIP CHECK -- MUST run before stripe.refunds.create().
      //
      // This previously refunded whatever charge_id the request body named,
      // with no verification at all; the only company_id filter came AFTER the
      // money had already moved, on a "best-effort" DB update that silently
      // no-ops for a charge belonging to someone else.
      //
      // Every tenant's charges live in ONE platform Stripe account, and
      // list_charges is likewise unscoped, so the whole chain was reachable:
      // enumerate another company's charge ids, then refund their revenue. The
      // caller saw a success response either way.
      //
      // A charge is ours only if we recorded it against this tenant.
      // The matched row is kept, not just counted: it is the ledger entry this
      // refund has to be written against, and it carries invoice_id, so the
      // invoice is reachable without a second round trip to Stripe.
      const LEDGER_COLS = "id, invoice_id, amount_cents, fee_cents, refunded_cents";
      type LedgerRow = { id: string; invoice_id: string | null; amount_cents: number; fee_cents: number; refunded_cents: number };

      const { data: ownedByCharge, error: ownedByChargeErr } = await supabase
        .from("payments")
        .select(LEDGER_COLS)
        .eq("company_id", companyId)
        .eq("stripe_charge_id", charge_id)
        .maybeSingle();
      // Refusing the refund is the right call either way, so the response below
      // stays deliberately vague. The LOG must not: "not owned by tenant" sends
      // whoever is on the phone with the customer hunting for the wrong charge,
      // when the truth is the ownership query never ran.
      if (ownedByChargeErr) {
        console.error("[manage-invoices] refund ownership lookup failed", { companyId, charge_id, error: ownedByChargeErr });
      }

      let ledgerRow = (ownedByCharge as LedgerRow | null) ?? null;
      let owned = !!ledgerRow;

      if (!owned) {
        // Older rows recorded the payment intent rather than the charge, so
        // resolve through Stripe and re-check against this tenant.
        try {
          const probe = await stripe.charges.retrieve(charge_id);
          const pi = typeof probe.payment_intent === "string"
            ? probe.payment_intent
            : probe.payment_intent?.id;
          if (pi) {
            const { data: ownedByIntent, error: ownedByIntentErr } = await supabase
              .from("payments")
              .select(LEDGER_COLS)
              .eq("company_id", companyId)
              .eq("stripe_payment_intent_id", pi)
              .maybeSingle();
            if (ownedByIntentErr) {
              console.error("[manage-invoices] refund ownership fallback lookup failed", { companyId, charge_id, pi, error: ownedByIntentErr });
            }
            ledgerRow = (ownedByIntent as LedgerRow | null) ?? null;
            owned = !!ledgerRow;
          }
        } catch (e) {
          console.warn("[manage-invoices] refund ownership probe failed:", (e as Error).message);
        }
      }

      if (!owned) {
        // Deliberately indistinguishable from "no such charge": confirming a
        // charge exists but belongs to someone else is itself a disclosure.
        console.error("[manage-invoices] refund refused: charge not owned by tenant", {
          companyId,
          charge_id,
        });
        return new Response(
          JSON.stringify({ error: "Charge not found for this account" }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const refundParams: Stripe.RefundCreateParams = { charge: charge_id };
      if (typeof amount_cents === "number" && amount_cents > 0) {
        refundParams.amount = Math.round(amount_cents);
      }
      if (reason && ["duplicate", "fraudulent", "requested_by_customer"].includes(reason)) {
        refundParams.reason = reason as Stripe.RefundCreateParams.Reason;
      }

      let refund: Stripe.Refund;
      try {
        // The charge is expanded for its CUMULATIVE amount_refunded, the same
        // figure charge.refunded carries, so this action and the webhook agree
        // on how much of the charge the ledger should say is refunded.
        refund = await stripe.refunds.create({ ...refundParams, expand: ["charge"] });
      } catch (e: any) {
        throw new Error(`Stripe refund failed: ${e?.message || "unknown error"}`);
      }

      // Everything below records a refund that has ALREADY settled at Stripe.
      //
      // It used to be "best-effort": a try/catch that logged a warning, writing
      // a status of 'refunded' / 'partially_refunded' -- two labels that
      // invoice_status did not have. So the write died with 22P02 every time,
      // the catch ate it, and the endpoint still answered 200. The money left
      // the business and the invoice went on reading 'paid'.
      //
      // Nothing here may fail quietly again. Stripe cannot be un-refunded from
      // this side, so if the books cannot be made to match it, the only repair
      // is a human with both windows open -- and they have to be told.
      //
      // IP-05. The webhook's charge.refunded records this same refund, and
      // either can arrive first. payments.refunded_cents is the high-water mark
      // both work to (_shared/refund-ledger.ts): the ledger row moves first, by
      // compare-and-set, and only the writer whose ledger UPDATE landed applies
      // the difference to the invoice and un-credits a deposit. The other finds
      // nothing left to record.
      const refundedCents = refund.amount || 0;
      const expandedCharge = refund.charge && typeof refund.charge === "object" ? refund.charge : null;
      const stripeCumulativeRefunded = expandedCharge
        ? expandedCharge.amount_refunded
        : (ledgerRow.refunded_cents || 0) + refundedCents;
      let invoiceStatus: string | null = null;
      let ledgerMoved = false;
      try {
        let settled = false;
        for (let attempt = 0; attempt < 3 && !settled; attempt++) {
          const { data: fresh, error: freshErr } = await supabase
            .from("payments")
            .select(LEDGER_COLS)
            .eq("id", ledgerRow.id)
            .eq("company_id", companyId)
            .maybeSingle();
          if (freshErr) throw freshErr;
          if (!fresh) throw new Error(`payments row ${ledgerRow.id} was not found while its refund was recorded`);
          const row = fresh as LedgerRow;

          const plan = planChargeRefund([row], stripeCumulativeRefunded);
          if (plan.kind === "apply" && plan.unallocatedCents > 0) {
            console.error("[manage-invoices] Stripe reports more refunded on this charge than its payments row took in", {
              companyId,
              charge_id,
              refund_id: refund.id,
              unallocated_cents: plan.unallocatedCents,
            });
          }
          if (plan.kind === "already_recorded" || plan.steps.length === 0) {
            // charge.refunded got here first, invoice and deposit un-credit
            // included. Write nothing; only say where the invoice now stands.
            settled = true;
            if (row.invoice_id) {
              const { data: invNow, error: invNowErr } = await supabase
                .from("invoices")
                .select("status")
                .eq("id", row.invoice_id)
                .eq("company_id", companyId)
                .maybeSingle();
              if (invNowErr) {
                console.warn("[manage-invoices] refund already recorded by the webhook; could not read the invoice status for the response", {
                  companyId,
                  charge_id,
                  error: invNowErr,
                });
              }
              invoiceStatus = invNow?.status ?? null;
            }
            break;
          }
          const step = plan.steps[0];

          // Read before anything is written, so a failure here leaves nothing half done.
          let surchargeOnInvoice = false;
          if ((row.fee_cents || 0) > 0 && row.invoice_id) {
            const { data: feeLines, error: feeLinesErr } = await supabase
              .from("invoice_line_items")
              .select("amount, description")
              .eq("company_id", companyId)
              .eq("invoice_id", row.invoice_id)
              .ilike("description", `${SURCHARGE_LINE_PREFIX}%`);
            if (feeLinesErr) throw feeLinesErr;
            surchargeOnInvoice = surchargeOnInvoiceFrom(feeLines, row.fee_cents);
          }

          const { data: moved, error: ledgerErr } = await supabase
            .from("payments")
            .update({
              refunded_cents: step.toCents,
              status: ledgerRefundStatus(row.amount_cents, step.toCents),
            })
            .eq("id", row.id)
            .eq("company_id", companyId)
            .eq("refunded_cents", step.fromCents)
            .select("id");
          if (ledgerErr) throw ledgerErr;
          // The webhook moved the row after it was read. Plan again from the new figure.
          if (!moved || moved.length === 0) continue;
          ledgerMoved = true;
          settled = true;

          const delta = invoiceShareOfRefund(row, step.fromCents, step.toCents, surchargeOnInvoice);
          if (row.invoice_id) {
            const applied = await applyRefundToInvoice(row.invoice_id, delta, step);
            invoiceStatus = applied.status;
            await uncreditRefundedDeposit({
              invoiceId: row.invoice_id,
              customerId: applied.customer_id,
              description: applied.description,
              refundedCents: applied.appliedBaseCents,
              context: { charge_id, refund_id: refund.id },
            });
          } else {
            // A payments row with no invoice_id is unlinked on purpose: money held
            // off an invoice that could not take it (IP-01, XC-06), or a deposit
            // whose invoice could not be made. Its refund is recorded in the ledger
            // only, as stripe-webhook's charge.refunded records it, so the invoice
            // ends the same whichever writer gets here first. Stripe is not asked
            // which invoice the charge paid: for money held off a void Stripe-hosted
            // invoice it names that invoice, and the refund would turn the void
            // invoice "refunded" (IP-17 review). No writer leaves invoice_id null for
            // any other reason, and production had no such row on 2026-09-17.
            console.warn("[manage-invoices] refund has no linked invoice", {
              companyId,
              charge_id,
              refund_id: refund.id,
            });
          }
        }
        if (!settled) {
          throw new Error(`payments row ${ledgerRow.id} kept changing while this refund was recorded`);
        }
      } catch (e) {
        console.error(
          "[manage-invoices] REFUND SETTLED AT STRIPE BUT WAS NOT RECORDED -- reconcile by hand",
          {
            companyId,
            charge_id,
            refund_id: refund.id,
            amount_cents: refundedCents,
            // True means the payments row carries the refund and the invoice
            // does not: the webhook will find it recorded and not repair it.
            ledger_recorded: ledgerMoved,
            reason: describeError(e),
          },
        );
        return new Response(
          JSON.stringify({
            error:
              `Stripe refunded $${(refundedCents / 100).toFixed(2)} (refund ${refund.id}), but it could not be ` +
              `written to the books. The money HAS left the account -- reconcile this invoice against Stripe by hand.`,
            refund: { id: refund.id, amount: refund.amount, status: refund.status },
            requires_reconciliation: true,
          }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({
          refund: { id: refund.id, amount: refund.amount, status: refund.status },
          invoice_status: invoiceStatus,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // ── RECORD MANUAL REFUND (offline / non-Stripe) ──
    if (action === "record_manual_refund") {
      const { invoice_id, amount_cents, note } = body;
      if (!invoice_id) throw new Error("invoice_id required");
      if (typeof amount_cents !== "number" || amount_cents <= 0) throw new Error("amount_cents required");

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, amount_paid, amount_due")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr || !inv) throw new Error("Invoice not found");

      const refundCents = Math.round(amount_cents);

      // Refunding more than was ever collected is a typo, not an intention. The
      // old code clamped it with Math.max(0, ...), so a mistyped amount quietly
      // became "fully refunded" and left no trace of the difference.
      if (refundCents > (inv.amount_paid || 0)) {
        throw new Error(
          `Refund of $${(refundCents / 100).toFixed(2)} exceeds the $${((inv.amount_paid || 0) / 100).toFixed(2)} collected on this invoice`,
        );
      }

      const applied = await applyRefundToInvoice(inv.id, { paidDeltaCents: refundCents, dueDeltaCents: 0 });

      // Ledger: book the money back out against the payments that brought it
      // in, newest first, through payments.refunded_cents -- which is what that
      // column and the refunded / partially_refunded payment_status labels are
      // for. (A negative payments row is not an option: amount_cents carries a
      // CHECK (amount_cents > 0).)
      //
      // What was here before inserted into `invoice_payments`, which is a VIEW
      // over payments, naming three columns -- amount_cents, note, recorded_by
      // -- that exist on neither. PostgREST rejected it every single time, and
      // because supabase-js RETURNS errors rather than throwing them, the
      // try/catch around it never fired: no row, no warning, no trace.
      let unallocated = refundCents;
      const { data: ledgerRows, error: ledgerReadErr } = await supabase
        .from("payments")
        .select("id, amount_cents, refunded_cents, stripe_charge_id, stripe_payment_intent_id")
        .eq("company_id", companyId)
        .eq("invoice_id", invoice_id)
        .order("received_at", { ascending: false });
      if (ledgerReadErr) throw ledgerReadErr;

      for (const row of ledgerRows || []) {
        if (unallocated <= 0) break;
        // An offline refund must not use up a Stripe charge's refundable amount.
        // refunded_cents on a Stripe row is the high-water mark refund_charge
        // and charge.refunded record against (IP-05), so a later real Stripe
        // refund would read as already recorded and never reach the invoice.
        if (row.stripe_charge_id || row.stripe_payment_intent_id) continue;
        const refundable = Math.max(0, (row.amount_cents || 0) - (row.refunded_cents || 0));
        if (refundable <= 0) continue;
        const take = Math.min(refundable, unallocated);
        const nowRefunded = (row.refunded_cents || 0) + take;
        const { error: rowErr } = await supabase
          .from("payments")
          .update({
            refunded_cents: nowRefunded,
            status: nowRefunded >= (row.amount_cents || 0) ? "refunded" : "partially_refunded",
          })
          .eq("id", row.id)
          .eq("company_id", companyId);
        if (rowErr) throw rowErr;
        unallocated -= take;
      }

      if (unallocated > 0) {
        // An offline refund can outrun the ledger: cash and cheque payments
        // predating the payments table were only ever recorded on the invoice.
        // The invoice is the authority for amount_paid, so this is not fatal --
        // but the two now disagree by this much, and the note the operator
        // typed has nowhere in the schema to live, so log both.
        console.warn("[manage-invoices] manual refund not fully allocated to payment rows", {
          companyId,
          invoice_id,
          unallocated_cents: unallocated,
          note: note || null,
          recorded_by: userId,
        });
      }

      return new Response(
        JSON.stringify({
          ok: true,
          amount_refunded: refundCents,
          amount_paid: applied.amount_paid,
          status: applied.status,
          unallocated_cents: unallocated,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    throw new Error(`Unknown action: ${action}`);
  } catch (error) {
    // Supabase rejects with a PLAIN OBJECT ({ message, code, details, hint }),
    // not an Error, and `throw insertError` sends it straight here. The old
    // `String(error)` turned every one of those into the literal text
    // "[object Object]" -- so a 42703 "column does not exist" reached the user,
    // the logs and the network tab as an empty complaint, and a create path
    // that could never succeed looked like a mystery 500.
    const msg = describeError(error);
    console.error("[manage-invoices] Error:", msg, error);
    if (error instanceof ConnectNotReadyError) {
      // 409, with `code`, so the Payments screen can show "Connect your Stripe
      // account" rather than an opaque error. Not 500: nothing is broken --
      // this tenant simply has not finished onboarding.
      return new Response(
        JSON.stringify({ error: msg, code: error.code }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: error.status },
      );
    }
    if (error instanceof TenantAuthError) {
      // Tenant boundary rejections carry their own status (404 for a row that
      // is not in the caller's company — deliberately indistinguishable from
      // "does not exist").
      return new Response(JSON.stringify({ error: msg }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: error.status,
      });
    }
    return new Response(JSON.stringify({ error: msg }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: error instanceof Error && error.message.includes("Forbidden") ? 403 : 500,
    });
  }
});
