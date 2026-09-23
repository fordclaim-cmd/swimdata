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
  syncMayOverwriteWithVoid,
  VOIDABLE_INVOICE_STATUSES,
} from "../_shared/invoice-void.ts";
import { decideIntentCredit, type IntentCreditDecision } from "../_shared/intent-credit.ts";
import { sendPaymentEmails } from "../_shared/payment-emails.ts";
import {
  invoiceAfterRefund,
  invoiceShareOfRefund,
  ledgerRefundStatus,
  planChargeRefund,
  SURCHARGE_LINE_PREFIX,
  surchargeOnInvoiceFrom,
} from "../_shared/refund-ledger.ts";
import { isDepositInvoiceDescription, pickRefundedDepositQuote, type RefundableQuote } from "../_shared/deposit-refund.ts";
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

/**
 * Stripe's subscription vocabulary is not this schema's.
 *
 * `customer_subscriptions.status` is the enum sub_status, whose members are
 * (active, past_due, paused, cancelled) — British spelling, four values.
 * Stripe's are (active, trialing, past_due, unpaid, incomplete,
 * incomplete_expired, canceled, paused) — American spelling, eight values.
 * Every place this function wrote Stripe's value straight through, or wrote the
 * literal "canceled", Postgres answered 22P02 and rejected the ENTIRE
 * statement. Proven live against this project:
 *
 *   update customer_subscriptions set status = 'canceled'
 *     -> 22P02 invalid input value for enum sub_status: "canceled"
 *   update customer_subscriptions set status = 'trialing'
 *     -> 22P02 invalid input value for enum sub_status: "trialing"
 *
 * So `cancel_subscription` cancelled the subscription at Stripe and then failed
 * to record it — the CRM still shows the customer as subscribed. And the
 * create/link inserts died whenever Stripe answered anything but "active" or
 * "past_due", leaving a subscription that bills every month with no row here at
 * all.
 *
 * Returning null for an unrecognised status is deliberate: a status this map
 * has never seen must not be guessed into a value that decides whether a
 * customer is billed. Callers omit `status` and log instead.
 */
const SUB_STATUS_BY_STRIPE: Record<string, "active" | "past_due" | "paused" | "cancelled"> = {
  active: "active",
  // A trial is a live subscription; this schema has no separate trial state.
  trialing: "active",
  past_due: "past_due",
  // Stripe gave up retrying, but the subscription is not cancelled.
  unpaid: "past_due",
  // First invoice unpaid — owed, not cancelled.
  incomplete: "past_due",
  incomplete_expired: "cancelled",
  canceled: "cancelled",
  paused: "paused",
};
function toSubStatus(stripeStatus: string | null | undefined) {
  return (stripeStatus && SUB_STATUS_BY_STRIPE[stripeStatus]) || null;
}

/**
 * Stripe's INVOICE vocabulary -> our `invoice_status` enum.
 *
 * The same defect as SUB_STATUS_BY_STRIPE above, one table over. `sync` wrote
 * `status: stripeInv.status || "draft"` straight into the column, but the two
 * vocabularies only overlap on three values:
 *
 *   Stripe: draft, open, paid, uncollectible, void
 *   Ours:   draft, sent, partial, paid, void, bad_debt, refunded,
 *           partially_refunded
 *
 * Proven live against this project:
 *   update invoices set status='open', amount_paid=9500 where id=...
 *     -> 22P02 invalid input value for enum invoice_status: "open"
 *   ... and the same for 'uncollectible'.
 *
 * Postgres rejects the WHOLE statement, so `amount_due` and `amount_paid` --
 * the numbers the office actually syncs for -- never landed either. A sync that
 * appeared to succeed (nothing read the update's result) left the invoice
 * showing stale money.
 *
 * `open` most nearly means `sent`: Stripe has finalised and issued it, nothing
 * has been collected. `uncollectible` most nearly means `bad_debt`: legitimate,
 * not going to be collected, stays in the history as a loss.
 *
 * Anything this map has never seen returns null and the caller OMITS `status`
 * rather than inventing one. A status that overstates what happened to the
 * money -- guessing "paid", or defaulting to "draft" over an invoice Stripe
 * already issued -- is worse than a status that did not move.
 */
const INVOICE_STATUS_BY_STRIPE: Record<
  string,
  "draft" | "sent" | "paid" | "void" | "bad_debt"
> = {
  draft: "draft",
  open: "sent",
  paid: "paid",
  uncollectible: "bad_debt",
  void: "void",
};
function toInvoiceStatus(stripeStatus: string | null | undefined) {
  return (stripeStatus && INVOICE_STATUS_BY_STRIPE[stripeStatus]) || null;
}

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

    const issueDraftsForCharge = async (draftIds: string[]): Promise<Array<{ id: string; updated_at: string }>> => {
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
        .select("id, updated_at");
      if (issueErr) {
        console.error("[manage-invoices] could not issue a draft before charging it", { companyId, draftIds, error: issueErr });
        throw new Error("Could not mark the draft invoice as issued; no payment was attempted");
      }
      const issued = (issuedRows ?? []) as Array<{ id: string; updated_at: string }>;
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
      return issued;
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

      const totalAmount = line_items.reduce((sum: number, li: any) => sum + (li.quantity * li.unit_amount), 0);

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

        for (const li of line_items) {
          await stripe.invoiceItems.create({
            customer: stripeCustomerId,
            invoice: stripeInvoiceId,
            description: li.description,
            amount: li.quantity * li.unit_amount,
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

      // Save line items
      const lineItemRows = line_items.map((li: any) => ({
        company_id: companyId,
        invoice_id: invoice.id,
        description: li.description,
        quantity: li.quantity,
        unit_amount: li.unit_amount,
        amount: li.quantity * li.unit_amount,
      }));
      await supabase.from("invoice_line_items").insert(lineItemRows);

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
          // is already written and the caller must not be made to retry. The
          // real fence is in src/pages/InvoiceCreate.tsx, which no longer loads
          // a trashed job to invoice in the first place.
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
      // amount_paid is selected so the finalize UPDATE can merge Stripe's figure
      // with the local ledger instead of overwriting it. See the note at the
      // write site.
      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, amount_paid")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; finalize not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; finalize not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      if (!inv.stripe_invoice_id) {
        // No Stripe invoice — just mark as sent locally. emailed tells the
        // screens that nobody was contacted, so they can say so (IP-24).
        await supabase
          .from("invoices")
          .update({ status: "sent", issued_at: new Date().toISOString() })
          .eq("id", invoice_id)
          .eq("company_id", companyId);
        return new Response(JSON.stringify({ success: true, emailed: false }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Handle repeated/concurrent send attempts safely (idempotent behavior)
      let stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);
      if (stripeInv.status === "draft") {
        try {
          stripeInv = await stripe.invoices.finalizeInvoice(inv.stripe_invoice_id);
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

      // Stripe emails the customer its hosted invoice here, so the screens must
      // not say nobody was contacted (IP-24). "already" means an earlier call
      // emailed them.
      let emailed = false;
      if (stripeInv.status === "open") {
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

      await supabase
        .from("invoices")
        .update({
          status: stripeInv.status === "paid" ? "paid" : "sent",
          issued_at: new Date().toISOString(),
          amount_due: stripeInv.amount_due,
          // Floor, not overwrite -- same reasoning as `sync`. A freshly
          // finalized Stripe invoice has collected nothing, but the local row
          // may already carry a counter payment Stripe never saw.
          amount_paid: Math.max(Number(inv.amount_paid) || 0, stripeInv.amount_paid),
          paid_at: stripeInv.status === "paid" && (stripeInv as any).status_transitions?.paid_at
            ? new Date((stripeInv as any).status_transitions.paid_at * 1000).toISOString()
            : null,
        })
        .eq("id", invoice_id)
        .eq("company_id", companyId);

      return new Response(JSON.stringify({ success: true, emailed }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SEND PORTAL EMAIL ──
    // Finalizes the Stripe invoice (without triggering Stripe's hosted email)
    // and sends OUR branded transactional email containing the client-portal pay link.
    if (action === "send_portal_email") {
      const { invoice_id } = body;
      if (!invoice_id) throw new Error("invoice_id required");

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, stripe_invoice_id, customer_id, invoice_number, amount_due, amount_paid, due_date")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; send not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; send not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      // Finalize without auto_advance email (mark as ready but do not let Stripe email it)
      let hostedInvoiceUrl: string | null = null;
      if (inv.stripe_invoice_id) {
        const stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);
        if (stripeInv.status === "draft") {
          try {
            // auto_advance=false prevents Stripe from auto-sending its own hosted email
            await stripe.invoices.update(inv.stripe_invoice_id, { auto_advance: false });
            const finalized = await stripe.invoices.finalizeInvoice(inv.stripe_invoice_id, { auto_advance: false } as any);
            hostedInvoiceUrl = (finalized as any).hosted_invoice_url || null;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (!msg.toLowerCase().includes("already") && !msg.toLowerCase().includes("non-draft")) {
              throw e;
            }
          }
        }
        if (!hostedInvoiceUrl) {
          try {
            const refreshed = await stripe.invoices.retrieve(inv.stripe_invoice_id);
            hostedInvoiceUrl = (refreshed as any).hosted_invoice_url || null;
          } catch (_) { /* ignore */ }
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

      // Mark invoice as sent in our DB
      await supabase
        .from("invoices")
        .update({ status: "sent", issued_at: new Date().toISOString() })
        .eq("id", invoice_id)
        .eq("company_id", companyId);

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
        throw new Error("Could not send email");
      }

      return new Response(JSON.stringify({ success: true, portal_url: portalUrl }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── SYNC STATUS from Stripe ──
    if (action === "sync") {
      const { invoice_id } = body;
      // amount_paid is selected so the merge below has the LOCAL figure to
      // compare against. Without it `inv.amount_paid` is undefined, Number()
      // makes that 0, and Math.max(0, stripe) is exactly the overwrite being
      // fixed -- the same bug, one layer down and invisible.
      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, status, amount_paid")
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
        // No Stripe link — return current local status
        return new Response(JSON.stringify({ status: inv.status, message: "No payment provider linked" }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const stripeInv = await stripe.invoices.retrieve(inv.stripe_invoice_id);

      // Money first: these two are the reason anyone presses Sync, and they are
      // written whether or not Stripe's status maps onto ours. Bundling an
      // unmapped status in with them is what made Postgres reject the entire
      // UPDATE and take amount_due/amount_paid down with it.
      // Stripe's figure is a FLOOR, not the truth. This overwrote amount_paid
      // with what the hosted Stripe invoice had collected, which erased every
      // payment recorded locally -- cash, check, Collect Payment -- that Stripe
      // never saw. Two sources of truth for one balance, and Sync was the
      // button that picked the wrong one. The local ledger can only ever be
      // ahead of Stripe (it knows everything Stripe knows plus what was taken
      // at the counter), so the merged value is the larger of the two.
      const localPaid = Number(inv.amount_paid) || 0;
      const updateData: Record<string, unknown> = {
        amount_due: stripeInv.amount_due,
        amount_paid: Math.max(localPaid, stripeInv.amount_paid),
      };

      let mappedStatus:
        | "draft"
        | "sent"
        | "partial"
        | "paid"
        | "void"
        | "bad_debt"
        | null = toInvoiceStatus(stripeInv.status);
      // Stripe says "open" for anything finalised and not settled, including an
      // invoice it has taken a part-payment against. Our enum distinguishes the
      // two, and the distinction comes from Stripe's OWN numbers rather than
      // from a guess: money has arrived, but not all of it.
      if (
        mappedStatus === "sent" &&
        typeof stripeInv.amount_paid === "number" &&
        typeof stripeInv.amount_due === "number" &&
        stripeInv.amount_paid > 0 &&
        stripeInv.amount_paid < stripeInv.amount_due
      ) {
        mappedStatus = "partial";
      }

      // collect_payment and auto_charge issue a draft locally without
      // finalizing its Stripe invoice, so Stripe can still say "draft" for an
      // invoice that has a Checkout session or an ACH debit in flight. Demoting
      // it would make it deletable again, which is exactly what issuing it
      // prevents.
      const keepIssuedStatus = mappedStatus === "draft" && inv.status !== "draft";
      // IP-22. write_off voids the Stripe twin, and a payment recorded here
      // (cash, check, Collect Payment) is one Stripe never saw, so Stripe's
      // "void" wrote over a written-off or paid invoice and took the record of
      // it out of every total. A void from Stripe never replaces money
      // collected, a write-off or a refund recorded here.
      const keepClosedStatus = mappedStatus === "void" && !syncMayOverwriteWithVoid(inv.status);

      if (mappedStatus && !keepIssuedStatus && !keepClosedStatus) {
        updateData.status = mappedStatus;
      } else if (!mappedStatus) {
        // Never pass an unmapped value through. The local status stays put and
        // the caller is told the sync was partial, instead of the whole write
        // dying on a 22P02 that nothing read.
        console.error("[manage-invoices] sync: unmapped Stripe invoice status; local status left unchanged", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status ?? null,
          localStatus: inv.status,
        });
      }

      if (stripeInv.status === "paid") {
        updateData.paid_at = new Date((stripeInv as any).status_transitions?.paid_at * 1000 || Date.now()).toISOString();
      }

      const { error: syncUpdateErr } = await supabase
        .from("invoices")
        .update(updateData)
        .eq("id", invoice_id)
        .eq("company_id", companyId);
      // An unchecked result here is how the 22P02 stayed invisible: the office
      // saw "Synced" over an invoice whose amounts had not moved.
      if (syncUpdateErr) {
        console.error("[manage-invoices] sync: invoice update failed", {
          companyId,
          invoiceId: invoice_id,
          stripeStatus: stripeInv.status ?? null,
          error: syncUpdateErr,
        });
        throw new Error("Could not save the synced invoice status or amounts");
      }

      return new Response(
        JSON.stringify({
          status: keepIssuedStatus || keepClosedStatus ? inv.status : (mappedStatus ?? inv.status),
          stripe_status: stripeInv.status ?? null,
          status_synced: mappedStatus !== null && !keepIssuedStatus && !keepClosedStatus,
          ...(keepIssuedStatus
            ? { message: "Amounts synced. Stripe still has this invoice as a draft, but it has already been issued here, so the status was left unchanged." }
            : keepClosedStatus
            ? {
                message: `Amounts synced. Stripe has this invoice as void, but it is ${
                  inv.status === "paid" ? "paid" : inv.status === "bad_debt" ? "written off" : "refunded"
                } here, so the status was left unchanged.`,
              }
            : mappedStatus
            ? {}
            : { message: `Amounts synced. Stripe status "${stripeInv.status ?? "unknown"}" has no equivalent here, so the status was left unchanged.` }),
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

      const { data: inv, error: invErr } = await supabase
        .from("invoices")
        .select("id, status, amount_due, amount_paid, stripe_invoice_id")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (invErr && invErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; write-off not attempted", { companyId, error: invErr });
        throw new Error("Could not read this invoice; write-off not attempted");
      }
      if (!inv) throw new Error("Invoice not found");

      const outstanding = (inv.amount_due || 0) - (inv.amount_paid || 0);
      if (outstanding <= 0) {
        throw new Error("Nothing to write off — this invoice is fully paid.");
      }
      if (inv.status === "void") {
        throw new Error("This invoice was voided, so there is no debt to write off.");
      }
      if (inv.status === "bad_debt") {
        return new Response(JSON.stringify({ success: true, already: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Stop Stripe chasing a debt we have given up on. Best-effort: the
      // write-off is our accounting decision and must not fail because Stripe
      // is unreachable or the invoice was already voided there.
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

      // amount_paid is preserved deliberately: a partly-paid invoice written off
      // is a loss of the REMAINDER, and zeroing it would erase money actually
      // collected.
      const { error: woErr } = await supabase
        .from("invoices")
        .update({
          status: "bad_debt",
          written_off_at: new Date().toISOString(),
          write_off_reason: String(reason).slice(0, 500),
          written_off_by: userId,
        })
        .eq("id", invoice_id)
        .eq("company_id", companyId);
      if (woErr) throw woErr;

      return new Response(
        JSON.stringify({ success: true, written_off_cents: outstanding }),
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
        .select("stripe_invoice_id, status, amount_paid")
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

      // Fetch the existing invoice to check Stripe status
      const { data: existingInv, error: existingInvErr } = await supabase
        .from("invoices")
        .select("stripe_invoice_id, status, accept_card, accept_ach")
        .eq("id", invoice_id)
        .eq("company_id", companyId)
        .single();
      if (existingInvErr && existingInvErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this invoice; update not attempted", { companyId, error: existingInvErr });
        throw new Error("Could not read this invoice; update not attempted");
      }

      // Update invoice record
      const updateData: any = {};
      if (description !== undefined) updateData.description = description || null;
      if (notes !== undefined) updateData.notes = notes || null;
      if (due_date !== undefined) updateData.due_date = due_date || null;
      if (location_id !== undefined) updateData.property_id = location_id || null;
      // partner_company_id / rev_share_* deliberately omitted -- see the create
      // branch above. The columns and their backing tables do not exist here.
      if (accept_card !== undefined) updateData.accept_card = !!accept_card;
      if (accept_ach !== undefined) updateData.accept_ach = !!accept_ach;
      Object.assign(updateData, notePlan.columns);

      if (Object.keys(updateData).length > 0) {
        // This write carries internal_notes and contract_text, and the page
        // takes note_columns: true below as proof they were stored. Its result
        // was ignored, so a failed write answered "updated" over a lost note.
        const { error: headerErr } = await supabase.from("invoices").update(updateData).eq("id", invoice_id).eq("company_id", companyId);
        if (headerErr) {
          console.error("[manage-invoices] invoice header update failed; nothing else was changed", {
            companyId,
            invoiceId: invoice_id,
            error: headerErr,
          });
          throw new Error("Could not save the invoice; nothing was changed");
        }
      }

      // Replace line items if provided
      if (line_items && line_items.length > 0) {
        // Guard: once an invoice has been sent, its amount is what Stripe
        // bills and what the customer sees. Silently changing it here leaves
        // the CRM out of sync with Stripe (which only re-syncs for drafts).
        // Editing a sent invoice must go through void + recreate.
        const editableStatuses = ["draft"];
        if (existingInv && !editableStatuses.includes(existingInv.status)) {
          return new Response(JSON.stringify({
            error: "This invoice has been sent, so its line items can no longer be edited. Void it and create a corrected invoice instead.",
          }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        // Delete old line items
        await supabase.from("invoice_line_items").delete().eq("invoice_id", invoice_id).eq("company_id", companyId);

        const totalAmount = line_items.reduce((sum: number, li: any) => sum + (li.quantity * li.unit_amount), 0);

        // Insert new line items
        const lineItemRows = line_items.map((li: any) => ({
          company_id: companyId,
          invoice_id,
          description: li.description,
          quantity: li.quantity,
          unit_amount: li.unit_amount,
          amount: li.quantity * li.unit_amount,
        }));
        await supabase.from("invoice_line_items").insert(lineItemRows);

        // Update total
        await supabase.from("invoices").update({ amount_due: totalAmount }).eq("id", invoice_id).eq("company_id", companyId);

        // Sync line items to Stripe if invoice is still a draft
        if (existingInv?.stripe_invoice_id && existingInv.status === "draft") {
          try {
            // Remove existing Stripe invoice items
            const existingItems = await stripe.invoiceItems.list({
              invoice: existingInv.stripe_invoice_id,
              limit: 100,
            });
            for (const item of existingItems.data) {
              await stripe.invoiceItems.del(item.id);
            }

            // Re-fetch Stripe invoice to get customer ID
            const stripeInv = await stripe.invoices.retrieve(existingInv.stripe_invoice_id);

            // Add updated line items to Stripe
            for (const li of line_items) {
              await stripe.invoiceItems.create({
                customer: stripeInv.customer as string,
                invoice: existingInv.stripe_invoice_id,
                description: li.description,
                amount: li.quantity * li.unit_amount,
                currency: "usd",
              });
            }

            // Update Stripe invoice metadata
            if (description !== undefined || due_date !== undefined) {
              const stripeUpdate: any = {};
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
              } as any);
            }
          } catch (stripeErr) {
            console.error("[manage-invoices] Failed to sync update to Stripe:", stripeErr);
            // Don't throw — local update succeeded, Stripe sync is best-effort for drafts
          }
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
          invoice_id: c.invoice,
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
              .select("stripe_payment_intent_id")
              .eq("company_id", companyId)
              .in("stripe_payment_intent_id", intentIds);
            if (bookedErr) throw bookedErr;
            return (booked ?? [])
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
      // deletable. See issueDraftsForCharge.
      const issued = inv.status === "draft" ? await issueDraftsForCharge([inv.id]) : [];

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
        .select("id, invoice_number, customer_id, amount_due, amount_paid, status, currency, stripe_customer_id")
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
      const draftIds = [...new Set(priced.filter((p) => p.invoice.status === "draft").map((p) => p.invoice.id))];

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
      // saved-card and record-only paths; a Checkout redirect settles in the
      // Stripe webhook instead, once the money has actually landed.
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
              ...(opts.paymentIntentId ? { stripe_payment_intent_id: opts.paymentIntentId } : {}),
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
            stripe_payment_intent_id: opts.paymentIntentId ?? null,
          });
          if (payErr) throw payErr;
        }
      };

      // ── 1. Charge a payment method already on file ──
      if (isSaved) {
        const issued = await issueDraftsForCharge(draftIds);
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
            // No allocation list, deliberately: nothing credits this debit
            // when it settles later (IP-57), so an intent naming invoices would
            // make auto_charge refuse them as "taken but not recorded" for
            // thirty days. Without one it refuses only while it clears.
            metadata: {
              type: "invoice_payment_batch",
              customer_id: payerId,
              base_amount_cents: String(baseCents),
              surcharge_cents: String(surchargeCents),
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
        // A saved bank account answers "processing" and is booked nowhere here,
        // so its drafts stay issued. Only a charge that moved nothing gives them
        // back.
        if (chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { status: paymentIntent.status })) {
          await releaseIssuedDrafts(issued);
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

      // The session URL stays payable for up to 24 hours and writes nothing to
      // the invoice until the webhook, so its drafts are issued first and stay
      // issued once the URL has been handed back.
      const issued = await issueDraftsForCharge(draftIds);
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

      // Get location service_cost
      const { data: location, error: locationErr } = await supabase
        .from("locations")
        .select("service_cost, name, address")
        .eq("id", location_id)
        .eq("company_id", companyId)
        .single();
      if (locationErr && locationErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this property's service cost; no subscription was created", { companyId, error: locationErr });
        throw new Error("Could not read this property's service cost; no subscription was created");
      }
      if (!location) throw new Error("Location not found");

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
        await supabase.from("locations").update({ service_cost: overrideCents }).eq("id", location_id).eq("company_id", companyId);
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

      // Create a Stripe product + price for this location
      const product = await stripe.products.create({
        name: `Monthly Pool Service - ${location.name || location.address}`,
        metadata: { location_id, customer_id },
      });

      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: amountCents,
        currency: "usd",
        recurring: { interval: "month" },
      });

      if (hasSavedMethod) {
        // Set default payment method on Stripe customer
        await stripe.customers.update(stripeCustomerId, {
          invoice_settings: { default_payment_method: savedMethods[0].stripe_payment_method_id },
        });

        // Create subscription directly
        const subscription = await stripe.subscriptions.create({
          customer: stripeCustomerId,
          items: [{ price: price.id }],
          default_payment_method: savedMethods[0].stripe_payment_method_id,
          metadata: { location_id, customer_id },
        });

        // Save to our DB. See SUB_STATUS_BY_STRIPE: a freshly created
        // subscription commonly comes back "incomplete", which is a 22P02
        // against sub_status and would have thrown away this whole row — a
        // subscription billing monthly at Stripe and invisible in the CRM.
        const mappedStatus = toSubStatus(subscription.status);
        if (!mappedStatus) {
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
          stripe_price_id: price.id,
          // status is NOT NULL here, so an unmapped value cannot simply be
          // omitted. past_due is the conservative stand-in: it shows the
          // subscription as needing attention rather than silently "active".
          status: mappedStatus ?? "past_due",
          amount: amountCents,
          current_period_start: new Date(subscription.current_period_start * 1000).toISOString(),
          current_period_end: new Date(subscription.current_period_end * 1000).toISOString(),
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
        // No saved payment method — create a Checkout Session in subscription mode
        // Legacy host, hard-coded; see ../_shared/app-url.ts. Base for the
        // Stripe success_url / cancel_url built just below.
        const origin = req.headers.get("origin") || appUrl();
        const session = await stripe.checkout.sessions.create({
          customer: stripeCustomerId,
          mode: "subscription",
          line_items: [{ price: price.id, quantity: 1 }],
          success_url: `${origin}/payments?tab=subscriptions&sub_success=true&customer_id=${customer_id}&location_id=${location_id}`,
          cancel_url: `${origin}/payments?tab=subscriptions`,
          metadata: { customer_id, location_id },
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

      const { data: location, error: locationErr } = await supabase
        .from("locations")
        .select("service_cost, name, address")
        .eq("id", location_id)
        .eq("company_id", companyId)
        .single();
      if (locationErr && locationErr.code !== "PGRST116") {
        console.error("[manage-invoices] Could not read this property's service cost; no autopay link was created", { companyId, error: locationErr });
        throw new Error("Could not read this property's service cost; no autopay link was created");
      }
      if (!location) throw new Error("Location not found");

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
        await supabase.from("locations").update({ service_cost: overrideCents }).eq("id", location_id).eq("company_id", companyId);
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

      const product = await stripe.products.create({
        name: `Monthly Pool Service - ${location.name || location.address}`,
        metadata: { location_id, customer_id },
      });
      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: amountCents,
        currency: "usd",
        recurring: { interval: "month" },
      });

      // Legacy host, hard-coded; see ../_shared/app-url.ts. Base for the
      // Stripe success_url / cancel_url built just below.
      const origin = req.headers.get("origin") || appUrl();
      const session = await stripe.checkout.sessions.create({
        customer: stripeCustomerId,
        mode: "subscription",
        // Force ACH for recurring service to avoid card processing fees on every cycle.
        payment_method_types: ["us_bank_account"],
        line_items: [{ price: price.id, quantity: 1 }],
        success_url: `${origin}/payments?tab=subscriptions&sub_success=true&customer_id=${customer_id}&location_id=${location_id}`,
        cancel_url: `${origin}/payments?tab=subscriptions`,
        metadata: { customer_id, location_id },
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
        // Mapped, not passed through — see SUB_STATUS_BY_STRIPE.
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
          current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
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
      // Mapped, not passed through — see SUB_STATUS_BY_STRIPE. "trialing" alone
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
      const { error: syncErr } = await supabase
        .from("customer_subscriptions")
        .update({
          current_period_start: new Date(stripeSub.current_period_start * 1000).toISOString(),
          current_period_end: new Date(stripeSub.current_period_end * 1000).toISOString(),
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
      // SUB_STATUS_BY_STRIPE from the object Stripe actually returned, so the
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

      const charge = await stripe.charges.retrieve(charge_id, {
        expand: ["customer", "invoice"],
      });

      const customer = charge.customer as Stripe.Customer | null;
      const invoice = charge.invoice as Stripe.Invoice | null;
      const pmd = charge.payment_method_details;

      // Try to find internal invoice number
      let invoiceNumber: string | null = null;
      if (invoice?.id) {
        const { data: inv, error: invErr } = await supabase
          .from("invoices")
          .select("invoice_number")
          .eq("stripe_invoice_id", invoice.id)
          .eq("company_id", companyId)
          .maybeSingle();
        if (invErr) {
          console.error("[manage-invoices] invoice-number lookup failed; the receipt shows no invoice number", { companyId, error: invErr });
        }
        if (inv) invoiceNumber = String(inv.invoice_number);
      }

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
          invoice_id: invoice?.id || null,
          invoice_number: invoiceNumber,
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
    // This write is never best-effort. Callers must let its error escape.
    const applyRefundToInvoice = async (
      invoiceId: string,
      delta: { paidDeltaCents: number; dueDeltaCents: number },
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
        const next = invoiceAfterRefund(row, delta);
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
            const applied = await applyRefundToInvoice(row.invoice_id, delta);
            invoiceStatus = applied.status;
            await uncreditRefundedDeposit({
              invoiceId: row.invoice_id,
              customerId: applied.customer_id,
              description: applied.description,
              refundedCents: applied.appliedBaseCents,
              context: { charge_id, refund_id: refund.id },
            });
          } else {
            // Rows written before payments.invoice_id was populated only know the
            // Stripe invoice, so fall back to matching on that. A held payment's
            // row has invoice_id null on purpose and no Stripe invoice, so it
            // never reaches the invoice it was held off.
            const charge = expandedCharge ?? await stripe.charges.retrieve(charge_id);
            const stripeInvoiceId = typeof charge.invoice === "string" ? charge.invoice : charge.invoice?.id;
            let matchedInvoiceId: string | null = null;
            if (stripeInvoiceId) {
              const { data, error } = await supabase
                .from("invoices")
                .select("id")
                .eq("stripe_invoice_id", stripeInvoiceId)
                .eq("company_id", companyId)
                .maybeSingle();
              if (error) throw error;
              matchedInvoiceId = data?.id ?? null;
            }
            if (matchedInvoiceId) {
              const applied = await applyRefundToInvoice(matchedInvoiceId, {
                paidDeltaCents: step.toCents - step.fromCents,
                dueDeltaCents: 0,
              });
              invoiceStatus = applied.status;
              await uncreditRefundedDeposit({
                invoiceId: matchedInvoiceId,
                customerId: applied.customer_id,
                description: applied.description,
                refundedCents: applied.appliedBaseCents,
                context: { charge_id, refund_id: refund.id },
              });
            } else {
              // A charge need not belong to an invoice -- a deposit taken at the
              // door does not -- so this is not a failure. It is still worth
              // seeing, because it means the refund has no invoice trail.
              console.warn("[manage-invoices] refund has no linked invoice", {
                companyId,
                charge_id,
                refund_id: refund.id,
              });
            }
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
