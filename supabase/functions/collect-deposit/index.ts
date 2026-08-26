import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";

// Quote numbers are integers in this schema, but a value that becomes a
// RegExp is escaped on principle: the day one is not an integer must not be
// the day this guard starts matching the wrong invoices.
function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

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
      return new Response(JSON.stringify({ error: "Not authorized to collect payments" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 403,
      });
    }

    const { quote_id, amount_cents, customer_email, customer_name, description, payment_method_type } = await req.json();
    if (!quote_id) throw new Error("quote_id is required");

    // ── Derive the amount server-side from the quote; never trust the client blindly ──
    //
    // deposit_paid_cents is selected because it is the ledger. It was not, and
    // that omission is what let a deposit be taken twice: the homeowner pays
    // through the portal or a Stripe checkout, the webhook credits
    // deposit_paid_cents, and this function -- which never looked -- happily
    // created a second checkout for the full deposit again.
    const { data: quote, error: quoteErr } = await supabaseAdmin
      .from("quotes")
      .select("id, quote_number, customer_id, amount_total, deposit_mode, deposit_type, deposit_value, deposit_paid_cents")
      .eq("id", quote_id)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // Every number below turns this row into an amount charged to a card. A
    // read that failed must not be flattened into "Quote not found" and must
    // never reach the arithmetic.
    if (quoteErr) {
      console.error("[collect-deposit] quote lookup failed; refusing to create a checkout", {
        companyId: caller.companyId,
        quoteId: quote_id,
        error: quoteErr,
      });
      throw new Error("Could not load this quote; no deposit was attempted");
    }
    if (!quote) throw new Error("Quote not found");

    const totalCents = Number(quote.amount_total) || 0;
    const depositValue = Number(quote.deposit_value) || 0;
    // What this quote asks for in total. With no deposit configured the office
    // collects the whole quote, so that is the required figure.
    const requiredCents =
      quote.deposit_mode === "deposit" && depositValue > 0
        ? quote.deposit_type === "percent"
          ? Math.round((totalCents * depositValue) / 100)
          : Math.round(depositValue * 100)
        : totalCents;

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

    // Three routes record a deposit and each writes its own description:
    //   office  (src/pages/CollectDeposit.tsx)  `Deposit for Quote #<first 8 of the id>`
    //   portal  (client-portal)                 `Deposit for Quote <first 8 of the id>`
    //   webhook (stripe-webhook)                `Deposit for Quote #<quote_number>`
    // The office's local is NAMED quoteNumber but holds `id.slice(0,8)`, which
    // is why that third format is the only one carrying a real quote number.
    // Match on the common prefix and filter in JS rather than assembling a
    // PostgREST `.or()` out of values that could contain its delimiters.
    const idPrefix = String(quote.id).slice(0, 8).toUpperCase();
    // Anchored on the right, because `#30` is a SUBSTRING of `#302`. This is
    // not hypothetical: the volume tenant's quote numbers run 1..302 today and
    // 100 of its pairs are prefixes of each other, so the unanchored
    // `.includes()` this replaces only needed one customer to hold two of them.
    // Proven live with quote #30 and an invoice reading
    // `Deposit for Quote #302`: it reported 10000 cents already paid and
    // refused a deposit that had never been paid at all. The error direction is
    // safe for the customer, but blocking a legitimate charge is still wrong.
    const quoteNumberRe = quote.quote_number == null
      ? null
      : new RegExp(`#${escapeForRegExp(String(quote.quote_number))}(?!\\d)`);
    const { data: depInvoices, error: depInvErr } = await supabaseAdmin
      .from("invoices")
      .select("amount_paid, description")
      .eq("company_id", caller.companyId)
      .eq("customer_id", quote.customer_id)
      .ilike("description", "%Deposit for Quote%");
    // A discarded error sums to zero, walks past the "already paid" guard and
    // bills the homeowner their deposit a second time. There is no safe amount
    // to charge when the prior-payments read failed, so charge nothing.
    if (depInvErr) {
      console.error("[collect-deposit] prior-deposit lookup failed; refusing to create a checkout", {
        companyId: caller.companyId,
        quoteId: quote_id,
        error: depInvErr,
      });
      throw new Error("Could not confirm what has already been paid on this quote; no deposit was attempted");
    }
    const invoicePaidCents = (depInvoices || [])
      .filter((i: { description: string | null }) => {
        const d = (i.description || "").toUpperCase();
        return d.includes(idPrefix) || (quoteNumberRe !== null && quoteNumberRe.test(d));
      })
      .reduce((sum: number, i: { amount_paid: number | null }) => sum + (Number(i.amount_paid) || 0), 0);

    const paidCents = Math.max(ledgerPaidCents, invoicePaidCents);
    const remainingCents = Math.max(0, requiredCents - paidCents);
    if (remainingCents <= 0) {
      // Refuse, loudly and specifically. The office screen shows the same
      // figure, but this function is the boundary -- it is what a tampered or
      // stale client has to get past.
      return new Response(
        JSON.stringify({
          error: "This quote's deposit has already been paid in full",
          code: "deposit_already_paid",
          required_cents: requiredCents,
          paid_cents: paidCents,
          remaining_cents: 0,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 409 },
      );
    }

    // A caller may collect a partial amount, but the cap is the REMAINING
    // balance -- not the full quote total, which is what allowed a second full
    // deposit through. An amount the caller did supply and that we cannot
    // honour is refused rather than quietly rewritten to something else.
    const requested = Number(amount_cents);
    let chargeCents: number;
    if (amount_cents === undefined || amount_cents === null || amount_cents === "") {
      chargeCents = remainingCents;
    } else if (!Number.isInteger(requested) || requested <= 0) {
      throw new Error("amount_cents must be a positive whole number of cents");
    } else if (requested > remainingCents) {
      return new Response(
        JSON.stringify({
          error: `Only ${remainingCents} cents remain on this quote's deposit; ${paidCents} cents have already been paid`,
          code: "amount_exceeds_remaining_deposit",
          required_cents: requiredCents,
          paid_cents: paidCents,
          remaining_cents: remainingCents,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 409 },
      );
    } else {
      chargeCents = requested;
    }
    if (chargeCents <= 0) throw new Error("Nothing to charge for this quote");

    // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
    const { data: ccSettings, error: ccSettingsError } = await supabaseAdmin
      .from("company_settings")
      .select("cc_surcharge_pct")
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // A discarded error and a `?? 3` fallback together mean an unreachable
    // settings row silently adds 3% to a homeowner's deposit. Every tenant in
    // this project has cc_surcharge_pct = 0.00; the default was never theirs.
    if (ccSettingsError) {
      console.error("[collect-deposit] surcharge lookup failed", {
        companyId: caller.companyId,
        error: ccSettingsError,
      });
      throw new Error("Could not read the card surcharge setting; deposit not attempted");
    }
    const CC_SURCHARGE_PCT = Number(ccSettings?.cc_surcharge_pct ?? 0) / 100;
    const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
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

    // Find or create Stripe customer
    let customerId: string | undefined;
    if (customer_email) {
      const customers = await stripe.customers.list({ email: customer_email, limit: 1 });
      if (customers.data.length > 0) {
        customerId = customers.data[0].id;
      } else {
        const newCustomer = await stripe.customers.create({
          email: customer_email,
          name: customer_name || undefined,
        });
        customerId = newCustomer.id;
      }
    }

    const origin = req.headers.get("origin") || "https://swimdata-crm.vercel.app";

    // Determine payment method types based on request
    const paymentMethodTypes = payment_method_type === "us_bank_account"
      ? ["us_bank_account"]
      : payment_method_type === "card"
        ? ["card"]
        : ["card", "us_bank_account"];

    // Create a one-time checkout session for the deposit
    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      customer_email: customerId ? undefined : customer_email,
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: chargeCents,
            product_data: {
              name: description || `Deposit for Quote`,
              description: `Quote ${quote_id.slice(0, 8).toUpperCase()}`,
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
      success_url: `${origin}/quotes/${quote_id}?deposit=success`,
      cancel_url: `${origin}/quotes/${quote_id}/collect-deposit`,
      metadata: {
        quote_id,
        type: "quote_deposit",
        base_amount_cents: String(chargeCents),
        expected_deposit_cents: String(requiredCents),
        // What the ledger said when this checkout was created. The webhook
        // credits deposit_paid_cents on the way back in; recording the figure
        // the cap was computed from makes a double-take reconstructable.
        deposit_paid_cents_at_checkout: String(paidCents),
        remaining_deposit_cents: String(remainingCents),
        surcharge_cents: String(surchargeCents),
      },
    }, { idempotencyKey: `quote-deposit-${quote_id}-${chargeCents}-${isCard ? "card" : "ach"}` });

    return new Response(JSON.stringify({ url: session.url }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200,
    });
  } catch (error) {
    console.error("Error creating deposit checkout:", error);
    if (error instanceof ConnectNotReadyError) {
      // 409 with a code so the quote screen can prompt the owner to connect
      // Stripe, rather than showing the homeowner a generic failure.
      return new Response(
        JSON.stringify({ error: error.message, code: error.code }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: error.status },
      );
    }
    if (error instanceof TenantAuthError) {
      return new Response(JSON.stringify({ error: error.message }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: error.status,
      });
    }
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
});
