/**
 * Platform billing — start a subscription checkout.
 *
 * This is integration (B): a pool company paying OnePolerApp for the SaaS.
 * Integration (A) — a homeowner paying a pool company — is `stripe-webhook`
 * and `manage-invoices`, and the two must never share a webhook endpoint or a
 * signing secret.
 *
 * Before this existed, src/marketing/SignupStart.tsx invoked an edge function
 * named "stripe-setup-intent" that was never written, discarded the response
 * with `void stripeData`, and navigated on regardless. There was no code path
 * by which anyone could pay for this product.
 *
 * Returns a Stripe Checkout URL. The subscription is not live until
 * `stripe-platform-webhook` receives checkout.session.completed — never trust
 * the browser's return trip to mark an account paid.
 */
import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { requireTenant, TenantAuthError, corsHeaders } from "../_shared/tenant.ts";

const PLANS = ["starter", "growth"] as const;
const INTERVALS = ["month", "year"] as const;
type PlanId = (typeof PLANS)[number];
type Interval = (typeof INTERVALS)[number];

/**
 * Stripe Price ids live in secrets, not in code — the same deployment runs
 * against test and live keys, and the price ids differ between them.
 * Names: STRIPE_PRICE_STARTER_MONTH, STRIPE_PRICE_GROWTH_YEAR, ...
 */
function priceIdFor(plan: PlanId, interval: Interval): string {
  const key = `STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`;
  const price = Deno.env.get(key);
  if (!price) throw new Error(`${key} is not configured`);
  // A product id is the mistake that was live on 2026-09-11:
  // STRIPE_PRICE_STARTER_MONTH held a prod_ id, so every Starter checkout
  // died inside Stripe with "No such price" and the office saw a bare 500.
  // Name the mistake at the source instead.
  if (!price.startsWith("price_")) {
    throw new Error(
      `${key} must be a Stripe price id (price_...), not "${price.slice(0, 5)}...". ` +
        "Copy the price id from the product's pricing table in the Stripe dashboard.",
    );
  }
  return price;
}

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
    // Only an owner may put the company on a paid plan.
    const caller = await requireTenant(req, { roles: ["owner"] });

    const body = await req.json().catch(() => ({}));
    const planId = String(body.plan_id ?? "") as PlanId;
    const interval = String(body.interval ?? "month") as Interval;

    if (!PLANS.includes(planId)) {
      return json({ error: `Unknown plan "${planId}". Expected one of: ${PLANS.join(", ")}.` }, 400);
    }
    if (!INTERVALS.includes(interval)) {
      return json({ error: `Unknown billing interval "${interval}".` }, 400);
    }

    // Resolve the price before anything touches Stripe. It used to be read
    // inside sessions.create, AFTER a Stripe customer had been created and
    // saved, so a misconfigured price secret left a customer on the company
    // for every failed attempt -- which in turn sent a never-subscribed account
    // into an empty billing portal.
    const priceId = priceIdFor(planId, interval);

    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) return json({ error: "Billing is not configured yet." }, 503);
    const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });

    const { data: company, error: companyError } = await caller.supabase
      .from("companies")
      .select("id, name, plan, status, trial_ends_at, stripe_platform_customer_id, stripe_subscription_id")
      .eq("id", caller.companyId)
      .maybeSingle();

    if (companyError || !company) {
      console.error("company lookup failed", companyError);
      return json({ error: "Could not load your account." }, 500);
    }

    // An account that already has a live subscription belongs in the billing
    // portal (to switch plans), not in a second checkout that would create a
    // duplicate subscription on the same customer.
    // This used to fire only when status === "active", so a tenant whose
    // subscription was past_due, trialing or suspended -- states in which
    // Stripe still holds a LIVE subscription that will resume billing -- could
    // open a second Checkout and end up with two subscriptions charging the
    // same customer. The only status under which a stored subscription id is
    // genuinely dead is canceled; everything else belongs in the billing
    // portal, where a plan change or a card update is a change to the ONE
    // subscription rather than the creation of another.
    if (company.stripe_subscription_id && company.status !== "canceled") {
      return json(
        {
          error: "already_subscribed",
          message: "This account already has a subscription. Manage it from the billing portal.",
          status: company.status,
        },
        409,
      );
    }

    // Reuse the tenant's Stripe Customer, or create one and remember it.
    let customerId = company.stripe_platform_customer_id as string | null;
    if (!customerId) {
      const { data: owner, error: ownerError } = await caller.supabase
        .from("profiles")
        .select("email, full_name")
        .eq("id", caller.userId)
        .eq("company_id", caller.companyId)
        .maybeSingle();
      // The Stripe customer created below is stored on the company and reused
      // for every future invoice. A discarded error here bakes in a customer
      // with no email — no receipts, no dunning mail — and nothing says so.
      if (ownerError) {
        console.error("[create-subscription-checkout] owner lookup failed; not creating a Stripe customer without an email", {
          companyId: caller.companyId,
          error: ownerError,
        });
        throw new Error("Could not read your account email; checkout not started");
      }

      const customer = await stripe.customers.create({
        name: company.name as string,
        email: (owner?.email as string) || undefined,
        // company_id is the join key the webhook uses when Stripe calls back.
        metadata: { company_id: caller.companyId, owner_user_id: caller.userId },
      });
      customerId = customer.id;

      const { error: saveError } = await caller.supabase
        .from("companies")
        .update({ stripe_platform_customer_id: customerId })
        .eq("id", caller.companyId);
      if (saveError) {
        // Not fatal for this request, but it would orphan the customer and
        // create a second one next time. Loud log, and the webhook will
        // reconcile from session metadata regardless.
        console.error("failed to persist stripe_platform_customer_id", saveError);
      }
    }

    // Carry any unused trial across to the subscription so signing up early
    // never costs a customer days they were promised.
    const trialEndsAt = company.trial_ends_at ? Date.parse(company.trial_ends_at as string) : NaN;
    const trialEndUnix = Number.isFinite(trialEndsAt) ? Math.floor(trialEndsAt / 1000) : 0;
    const nowUnix = Math.floor(Date.now() / 1000);
    // Stripe requires trial_end to be at least 48h out; below that just bill now.
    const honourTrial = company.status === "trialing" && trialEndUnix > nowUnix + 172_800;

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: caller.companyId,
      allow_promotion_codes: true,
      billing_address_collection: "auto",
      subscription_data: {
        ...(honourTrial ? { trial_end: trialEndUnix } : {}),
        metadata: { company_id: caller.companyId, plan_id: planId, interval },
      },
      // Metadata is duplicated onto the session because
      // checkout.session.completed carries the session, not the subscription.
      metadata: { company_id: caller.companyId, plan_id: planId, interval },
      success_url: `${appUrl()}/settings?tab=billing&checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl()}/settings?tab=billing&checkout=cancelled`,
    });

    return json({ url: session.url, session_id: session.id });
  } catch (err) {
    if (err instanceof TenantAuthError) {
      return json({ error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "Checkout could not be started.";
    console.error("create-subscription-checkout failed", err);
    return json({ error: message }, 500);
  }
});
