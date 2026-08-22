import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseClient = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? ""
  );

  try {
    // Authenticate the requesting user (business owner/admin)
    const authHeader = req.headers.get("Authorization")!;
    const token = authHeader.replace("Bearer ", "");
    const { data: userData, error: userError } = await supabaseClient.auth.getUser(token);
    if (userError || !userData.user) throw new Error("Not authenticated");

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    // Only admins/managers may originate a charge against a quote.
    const { data: roles } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", userData.user.id);
    const allowed = (roles || []).some((r: any) => r.role === "admin" || r.role === "manager");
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
      .eq("id", 1)
      .maybeSingle();
    const CC_SURCHARGE_PCT = Number(ccSettings?.cc_surcharge_pct ?? 3) / 100;
    const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
    const isCard = payment_method_type !== "us_bank_account";
    const surchargeCents = isCard ? Math.round(chargeCents * CC_SURCHARGE_PCT) : 0;

    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") || "", {
      apiVersion: "2025-08-27.basil",
    });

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
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
});
