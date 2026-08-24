import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { requireTenant, TenantAuthError, corsHeaders } from "../_shared/tenant.ts";
import { getConnectStatus } from "../_shared/stripe-connect.ts";

/**
 * Stripe Connect onboarding — gives each pool company its own Stripe account so
 * homeowner payments reach THEIR bank rather than the platform's.
 *
 * Express accounts: Stripe hosts the onboarding and owns identity verification,
 * so this project never touches SSNs, bank numbers or business documents. That
 * is the entire reason for the redirect dance below -- the sensitive fields are
 * collected on Stripe's domain, not ours.
 *
 * Actions:
 *   start      create the account if needed, return a hosted onboarding link
 *   status     current state, refreshed from Stripe
 *   dashboard  one-time login link to the tenant's Express dashboard
 *
 * NOT for platform billing. A pool company paying US for their subscription
 * goes through create-subscription-checkout against the platform account.
 *
 * Env: STRIPE_SECRET_KEY, APP_URL
 */

const PLAN_ROLES = ["owner"];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function appUrl(): string {
  return (Deno.env.get("APP_URL") ?? "https://www.onepolerapp.com").replace(/\/+$/, "");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    // Connecting a bank account is the owner's decision, not a dispatcher's.
    const caller = await requireTenant(req, { roles: PLAN_ROLES });

    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) return json({ error: "Stripe is not configured yet." }, 503);
    const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "status");

    const { data: company, error: companyError } = await caller.supabase
      .from("companies")
      .select("id, name, stripe_connect_account_id, connect_charges_enabled, connect_payouts_enabled")
      .eq("id", caller.companyId)
      .maybeSingle();

    if (companyError || !company) {
      console.error("company lookup failed", companyError);
      return json({ error: "Could not load your account." }, 500);
    }

    let accountId = company.stripe_connect_account_id as string | null;

    // ── STATUS ──────────────────────────────────────────────────────────────
    if (action === "status") {
      if (!accountId) {
        return json({ connected: false, charges_enabled: false, payouts_enabled: false });
      }

      // Ask Stripe rather than trusting our columns. The account.updated webhook
      // keeps them fresh, but a tenant refreshing this page right after
      // onboarding should not have to wait for a webhook to see the truth.
      const acct = await stripe.accounts.retrieve(accountId);

      const chargesEnabled = acct.charges_enabled === true;
      const payoutsEnabled = acct.payouts_enabled === true;

      if (
        chargesEnabled !== company.connect_charges_enabled ||
        payoutsEnabled !== company.connect_payouts_enabled
      ) {
        await caller.supabase
          .from("companies")
          .update({
            connect_charges_enabled: chargesEnabled,
            connect_payouts_enabled: payoutsEnabled,
          })
          .eq("id", caller.companyId);
      }

      return json({
        connected: true,
        account_id: accountId,
        charges_enabled: chargesEnabled,
        payouts_enabled: payoutsEnabled,
        details_submitted: acct.details_submitted === true,
        // What Stripe is still waiting on, so the UI can say something specific
        // instead of "pending".
        requirements_due: acct.requirements?.currently_due ?? [],
        disabled_reason: acct.requirements?.disabled_reason ?? null,
      });
    }

    // ── START / RESUME ONBOARDING ───────────────────────────────────────────
    if (action === "start") {
      if (!accountId) {
        const { data: owner } = await caller.supabase
          .from("profiles")
          .select("email")
          .eq("id", caller.userId)
          .eq("company_id", caller.companyId)
          .maybeSingle();

        const account = await stripe.accounts.create({
          type: "express",
          country: "US",
          email: (owner?.email as string) ?? undefined,
          capabilities: {
            card_payments: { requested: true },
            transfers: { requested: true },
          },
          business_profile: {
            name: (company.name as string) ?? undefined,
            product_description: "Swimming pool cleaning and maintenance services",
          },
          // Ties the account back to a tenant, so account.updated can find the
          // company without a reverse lookup.
          metadata: { company_id: caller.companyId },
        });

        accountId = account.id;

        // Persist BEFORE returning the link. If we handed back a link and failed
        // to save, the next "start" would create a second Stripe account and
        // orphan the first -- and orphaned Connect accounts cannot be deleted
        // once onboarding begins.
        const { error: saveError } = await caller.supabase
          .from("companies")
          .update({ stripe_connect_account_id: accountId })
          .eq("id", caller.companyId);

        if (saveError) {
          console.error("failed to persist connect account id", { accountId, saveError });
          return json({ error: "Could not save your Stripe account. Please try again." }, 500);
        }
      }

      // Account links are single-use and expire in minutes, so one is minted per
      // request rather than stored.
      const link = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: `${appUrl()}/settings?tab=payments&connect=refresh`,
        return_url: `${appUrl()}/settings?tab=payments&connect=done`,
        type: "account_onboarding",
      });

      return json({ url: link.url, account_id: accountId });
    }

    // ── EXPRESS DASHBOARD ───────────────────────────────────────────────────
    if (action === "dashboard") {
      if (!accountId) return json({ error: "No Stripe account connected yet." }, 409);

      const status = await getConnectStatus(caller.supabase, caller.companyId);
      if (!status.chargesEnabled) {
        // Stripe rejects login links for accounts that have not finished
        // onboarding; returning the reason beats surfacing a raw Stripe error.
        return json({ error: "Finish connecting your account first.", code: "onboarding_incomplete" }, 409);
      }

      const login = await stripe.accounts.createLoginLink(accountId);
      return json({ url: login.url });
    }

    return json({ error: `Unknown action "${action}".` }, 400);
  } catch (err) {
    if (err instanceof TenantAuthError) {
      return json({ error: err.message }, err.status);
    }
    console.error("connect-onboarding failed:", err);
    return json({ error: err instanceof Error ? err.message : "Unexpected error" }, 500);
  }
});
