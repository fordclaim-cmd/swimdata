import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";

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
    const { data: quote } = await supabaseAdmin
      .from("quotes")
      .select("id, amount_total, deposit_mode, deposit_type, deposit_value")
      .eq("id", quote_id)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    if (!quote) throw new Error("Quote not found");

    const totalCents = Number(quote.amount_total) || 0;
    const depositValue = Number(quote.deposit_value) || 0;
    const expectedDepositCents =
      quote.deposit_mode === "deposit" && depositValue > 0
        ? quote.deposit_type === "percent"
          ? Math.round((totalCents * depositValue) / 100)
          : Math.round(depositValue * 100)
        : totalCents;

    // A caller may collect a different amount (e.g. partial), but it must be a
    // sane integer within the quote total. Otherwise fall back to the derived deposit.
    const requested = Number(amount_cents);
    const chargeCents =
      Number.isInteger(requested) && requested > 0 && requested <= totalCents
        ? requested
        : expectedDepositCents;
    if (chargeCents <= 0) throw new Error("Nothing to charge for this quote");

    // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
    const { data: ccSettings } = await supabaseAdmin
      .from("company_settings")
      .select("cc_surcharge_pct")
      .eq("company_id", caller.companyId)
      .maybeSingle();
    const CC_SURCHARGE_PCT = Number(ccSettings?.cc_surcharge_pct ?? 3) / 100;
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
        expected_deposit_cents: String(expectedDepositCents),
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
