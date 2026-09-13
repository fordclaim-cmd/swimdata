/**
 * Platform billing — open the Stripe Customer Portal.
 *
 * Lets an owner change plan, update their card, download invoices, or cancel
 * without us rebuilding any of that. Stripe hosts it; we only mint a session.
 *
 * Plan changes made in the portal come back to us as
 * customer.subscription.updated on `stripe-platform-webhook`, which is the
 * single writer of subscription state.
 */
import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { requireTenant, TenantAuthError, corsHeaders } from "../_shared/tenant.ts";

function appUrl(): string {
  return (Deno.env.get("APP_URL") ?? "https://www.onepolerapp.com").replace(/\/+$/, "");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const caller = await requireTenant(req, { roles: ["owner"] });

    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) return json({ error: "Billing is not configured yet." }, 503);
    const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });

    const { data: company, error } = await caller.supabase
      .from("companies")
      .select("stripe_platform_customer_id, stripe_subscription_id")
      .eq("id", caller.companyId)
      .maybeSingle();

    if (error) {
      console.error("company lookup failed", error);
      return json({ error: "Could not load your account." }, 500);
    }

    const customerId = company?.stripe_platform_customer_id as string | null;
    // A Stripe customer is not a subscription. create-subscription-checkout
    // creates the customer before Stripe Checkout opens, so an owner who
    // started checkout and walked away (or whose checkout failed) has a
    // customer id and nothing else. Sending that account into the portal
    // showed an empty page with nothing to manage; the Billing tab needs the
    // 409 to offer checkout instead.
    if (!customerId || !company?.stripe_subscription_id) {
      // Never subscribed — there is nothing for the portal to show. The caller
      // should be sent to checkout instead.
      return json(
        { error: "no_subscription", message: "This account has no billing history yet." },
        409,
      );
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${appUrl()}/settings?tab=billing`,
    });

    return json({ url: session.url });
  } catch (err) {
    if (err instanceof TenantAuthError) {
      return json({ error: err.message }, err.status);
    }
    console.error("billing-portal failed", err);
    return json({ error: err instanceof Error ? err.message : "Could not open billing." }, 500);
  }
});
