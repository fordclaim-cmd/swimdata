import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { requireTenant, TenantAuthError, corsHeaders } from "../_shared/tenant.ts";
import { getConnectStatus } from "../_shared/stripe-connect.ts";

/**
 * Stripe Connect onboarding — gives each pool company its own Stripe account so
 * homeowner payments reach THEIR bank rather than the platform's.
 *
 * Stripe hosts the onboarding and owns identity verification, so this project
 * never touches SSNs, bank numbers or business documents. That is the entire
 * reason for the redirect dance below -- the sensitive fields are collected on
 * Stripe's domain, not ours.
 *
 * Actions:
 *   start      create the account if needed, return a hosted onboarding link
 *   status     current state, refreshed from Stripe
 *   dashboard  link the tenant to their Stripe dashboard
 *
 * NOT for platform billing. A pool company paying US for their subscription
 * goes through create-subscription-checkout against the platform account.
 *
 * Env: STRIPE_SECRET_KEY, APP_URL
 *
 * ─── WHY THIS FILE TALKS TO STRIPE TWO DIFFERENT WAYS ──────────────────────
 *
 * Accounts v1 is closed to new integrations. `stripe.accounts.create({type:
 * "express", ...})` now fails with "Stripe no longer recommends Accounts v1 for
 * new Connect integrations. Create connected accounts with POST
 * /v2/core/accounts instead." The dashboard's Accounts-v1 compatibility toggle
 * was flipped twice and did not change the answer, so v1 creation is treated as
 * unavailable, not as a configuration problem.
 *
 * The pinned SDK (stripe@18.5.0, Basil) has NO v2 account surface: its
 * `v2.core` namespace contains only `events` and `eventDestinations`. The v2
 * Account resources arrived in stripe-node 20.x alongside API version
 * 2025-12-15.clover. Bumping the pin would change v1 object shapes underneath
 * _shared/stripe-connect.ts and all 81 money call sites, which is a far larger
 * risk than this migration. So the two v2 endpoints are called with a plain
 * `fetch` and an explicit Stripe-Version header (see `stripeV2` below), and
 * EVERYTHING ELSE keeps using the existing Basil SDK client unchanged.
 *
 * `status` deliberately stays on the v1 `accounts.retrieve`. Stripe documents
 * that a v2 account id passed to a v1 endpoint returns a v1-shaped body, which
 * keeps `charges_enabled` / `payouts_enabled` / `details_submitted` /
 * `requirements` -- the exact fields this endpoint's response contract, the
 * account.updated webhook, and getConnectStatus's fail-closed gate are built
 * on. A v2 read is kept only as a fallback, and it fails CLOSED.
 */

const PLAN_ROLES = ["owner"];

/**
 * Minimum API version that knows /v2/core/accounts. The client pin stays on
 * Basil; only these two requests are sent as Clover, so no existing v1 call
 * changes behaviour.
 */
const STRIPE_V2_VERSION = "2025-12-15.clover";

/** Where a full-dashboard connected account signs in. Not tenant-specific. */
const STRIPE_DASHBOARD_URL = "https://dashboard.stripe.com/";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function appUrl(): string {
  return (Deno.env.get("APP_URL") ?? "https://www.onepolerapp.com").replace(/\/+$/, "");
}

interface StripeV2Error {
  status: number;
  code: string | null;
  message: string;
}

class StripeV2RequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(e: StripeV2Error) {
    super(e.message);
    this.name = "StripeV2RequestError";
    this.status = e.status;
    this.code = e.code;
  }
}

/**
 * One request to the Stripe v2 REST API.
 *
 * v2 is JSON in and JSON out (v1 is form-encoded), which is the main reason a
 * hand-rolled call is tolerable here: there is no encoding to get subtly wrong.
 *
 * `idempotencyKey` matters more than usual on this endpoint. If account
 * creation succeeds but the response never reaches us, a retry with the same
 * key replays the FIRST account instead of creating a second one -- and a
 * second connected account is the one mistake here with no undo.
 */
async function stripeV2(
  secretKey: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secretKey}`,
    "Stripe-Version": STRIPE_V2_VERSION,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const res = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }

  if (!res.ok) {
    // v2 errors arrive as {error:{type,code,message}}; older/edge shapes put
    // code and message at the top level. Read both rather than assume.
    const err = (parsed.error ?? parsed) as Record<string, unknown>;
    throw new StripeV2RequestError({
      status: res.status,
      code: typeof err.code === "string" ? err.code : null,
      message:
        typeof err.message === "string"
          ? err.message
          : `Stripe returned ${res.status} for ${method} ${path}`,
    });
  }

  return parsed;
}

/**
 * The v2 account body for a pool company.
 *
 * The three fields below are settable ONLY at creation and have no migration
 * path, so they are stated explicitly rather than left to a default:
 *
 *   dashboard: "full"          the tenant gets a real Stripe dashboard
 *   fees_collector: "stripe"   the CONNECTED account pays its own processing
 *   losses_collector: "stripe" ...and its own dispute losses
 *
 * That is the platform's settled business model: direct charges, no
 * application_fee_amount anywhere, the platform takes no per-transaction cut
 * and absorbs no fees, and the Payments screen says so in as many words. The
 * alternative, dashboard:"express", FORCES fees_collector/losses_collector to
 * "application" -- the platform would then pay ~2.9%+30c and every dispute fee
 * while collecting nothing. Do not "simplify" this to express.
 *
 * Only the `merchant` configuration is attached. `recipient` exists for
 * INDIRECT charges (v1 `transfers`, now `stripe_balance.stripe_transfers`);
 * this platform is direct-charge only -- no transfer_data, no on_behalf_of --
 * so requesting it would drag extra KYC into onboarding for a capability that
 * is never used.
 *
 * `include` is not decoration: v2 returns null for unrequested properties
 * regardless of their real values, so omitting it makes a healthy account look
 * unconfigured.
 */
function accountCreateBody(params: {
  companyId: string;
  companyName: string | null;
  ownerEmail: string | null;
}) {
  return {
    dashboard: "full",
    contact_email: params.ownerEmail ?? undefined,
    display_name: params.companyName ?? undefined,
    identity: { country: "us" },
    configuration: {
      merchant: { capabilities: { card_payments: { requested: true } } },
    },
    defaults: {
      currency: "usd",
      responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
    },
    // Ties the account back to a tenant, so account.updated can find the
    // company without a reverse lookup.
    metadata: { company_id: params.companyId },
    include: ["configuration.merchant", "identity", "requirements", "defaults"],
  };
}

/** Reads a nested path off a v2 object without exploding on a null branch. */
function pick(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Shape of this endpoint's `status` response — unchanged from the v1 era. */
interface StatusShape {
  connected: true;
  account_id: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  requirements_due: string[];
  disabled_reason: string | null;
}

/**
 * v2 account -> the v1-shaped status this endpoint has always returned.
 *
 * Used ONLY when the v1 retrieve fails. Every unknown maps to the pessimistic
 * value: a capability that is not literally "active" is not enabled. The gate
 * that spends money reads these booleans, so guessing upward here would be the
 * one bug that costs real money.
 */
function statusFromV2(accountId: string, acct: Record<string, unknown>): StatusShape {
  const cardStatus = pick(acct, "configuration.merchant.capabilities.card_payments.status");
  const payoutStatus = pick(acct, "configuration.merchant.capabilities.stripe_balance.payouts.status");

  const entries = pick(acct, "requirements.entries");
  const due: string[] = Array.isArray(entries)
    ? entries
        .filter((e) => {
          const s = pick(e, "minimum_deadline.status");
          return s === "currently_due" || s === "past_due";
        })
        .map((e) => String(pick(e, "description") ?? ""))
        .filter(Boolean)
    : [];

  const applied = pick(acct, "applied_configurations");

  return {
    connected: true,
    account_id: accountId,
    charges_enabled: cardStatus === "active",
    payouts_enabled: payoutStatus === "active",
    // v2 has no details_submitted. The closest honest reading is "the merchant
    // configuration has been applied and nothing is waiting on the user".
    details_submitted:
      Array.isArray(applied) && applied.includes("merchant") && due.length === 0,
    requirements_due: due,
    // v2 has no requirements.disabled_reason. Surface the first blocking error
    // code instead of inventing one.
    disabled_reason:
      (Array.isArray(entries)
        ? entries
            .map((e) => {
              const errs = pick(e, "errors");
              return Array.isArray(errs) && errs.length > 0 ? String(pick(errs[0], "code") ?? "") : "";
            })
            .find(Boolean)
        : null) || null,
  };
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
      //
      // v1 retrieve, on purpose: Stripe returns a v1-shaped body for a v2
      // account id, which is the only way to keep this response, the webhook
      // handler and the fail-closed gate reading the same five fields.
      let shape: StatusShape;
      let authoritative = true;
      try {
        const acct = await stripe.accounts.retrieve(accountId);
        shape = {
          connected: true,
          account_id: accountId,
          charges_enabled: acct.charges_enabled === true,
          payouts_enabled: acct.payouts_enabled === true,
          details_submitted: acct.details_submitted === true,
          // What Stripe is still waiting on, so the UI can say something
          // specific instead of "pending".
          requirements_due: acct.requirements?.currently_due ?? [],
          disabled_reason: acct.requirements?.disabled_reason ?? null,
        };
      } catch (v1Err) {
        console.warn("v1 accounts.retrieve failed for a v2 account, falling back to v2", v1Err);
        const acct = await stripeV2(
          stripeKey,
          "GET",
          `/v2/core/accounts/${encodeURIComponent(accountId)}` +
            "?include=configuration.merchant&include=identity&include=requirements&include=defaults",
        );
        shape = statusFromV2(accountId, acct);
        // Answer from the fallback, but do NOT write it down. See below.
        authoritative = false;
      }

      // Only an authoritative read updates the stored flags.
      //
      // The fallback runs precisely when something is already off — a 429, a
      // 5xx, or the propagation window right after an account is created — and
      // it can legitimately report a not-yet-ready account as charges_enabled
      // false. Persisting that turned a transient blip into a durable "this
      // tenant cannot take payments", which is a self-inflicted outage that
      // nothing would clear until someone opened this screen again at a luckier
      // moment. The caller still gets the fallback's answer; the database keeps
      // the last reading it could trust.
      if (
        authoritative &&
        (shape.charges_enabled !== company.connect_charges_enabled ||
          shape.payouts_enabled !== company.connect_payouts_enabled)
      ) {
        await caller.supabase
          .from("companies")
          .update({
            connect_charges_enabled: shape.charges_enabled,
            connect_payouts_enabled: shape.payouts_enabled,
          })
          .eq("id", caller.companyId);
      }

      return json(shape);
    }

    // ── START / RESUME ONBOARDING ───────────────────────────────────────────
    if (action === "start") {
      if (!accountId) {
        const { data: owner, error: ownerError } = await caller.supabase
          .from("profiles")
          .select("email")
          .eq("id", caller.userId)
          .eq("company_id", caller.companyId)
          .maybeSingle();
        // A Connect account is created once and is awkward to replace. Sending
        // Stripe a null owner email because a SELECT failed leaves the tenant
        // with an account Stripe cannot contact for verification, and the
        // discarded error gave no clue why onboarding stalled.
        if (ownerError) {
          console.error("[connect-onboarding] owner email lookup failed; not creating a Connect account without it", {
            companyId: caller.companyId,
            error: ownerError,
          });
          throw new Error("Could not read your account email; Connect account not created");
        }

        let created: Record<string, unknown>;
        try {
          created = await stripeV2(
            stripeKey,
            "POST",
            "/v2/core/accounts",
            accountCreateBody({
              companyId: caller.companyId,
              companyName: (company.name as string) ?? null,
              ownerEmail: (owner?.email as string) ?? null,
            }),
            // Deterministic on purpose: a retried request replays the same
            // account rather than minting a second one. See stripeV2.
            `connect-account-${caller.companyId}`,
          );
        } catch (err) {
          if (
            err instanceof StripeV2RequestError &&
            err.code === "accounts_v2_access_blocked"
          ) {
            // Platform-level configuration, not a tenant problem: the platform
            // has to be registered for Accounts v2 at
            // dashboard.stripe.com/settings/connect/platform-setup. Nothing was
            // created. Same 503 family as a missing key.
            console.error("Accounts v2 is not enabled for this platform", err.message);
            return json(
              {
                error: "Stripe is not configured yet.",
                code: "accounts_v2_not_enabled",
              },
              503,
            );
          }
          throw err;
        }

        const newId = typeof created.id === "string" ? created.id : null;
        if (!newId) {
          console.error("Stripe returned an account with no id", created);
          return json({ error: "Stripe did not return an account." }, 500);
        }
        accountId = newId;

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
      //
      // v2 reshapes this: refresh_url and return_url move INSIDE use_case, and
      // `configurations` must match the configurations actually on the account
      // or Stripe answers configs_must_match_to_use_account_links.
      const link = await stripeV2(stripeKey, "POST", "/v2/core/account_links", {
        account: accountId,
        use_case: {
          type: "account_onboarding",
          account_onboarding: {
            configurations: ["merchant"],
            refresh_url: `${appUrl()}/settings?tab=payments&connect=refresh`,
            return_url: `${appUrl()}/settings?tab=payments&connect=done`,
          },
        },
      });

      const url = typeof link.url === "string" ? link.url : null;
      if (!url) {
        console.error("Stripe returned an account link with no url");
        return json({ error: "Stripe did not return an onboarding link." }, 500);
      }

      return json({ url, account_id: accountId });
    }

    // ── STRIPE DASHBOARD ────────────────────────────────────────────────────
    if (action === "dashboard") {
      if (!accountId) return json({ error: "No Stripe account connected yet." }, 409);

      const status = await getConnectStatus(caller.supabase, caller.companyId);
      if (!status.chargesEnabled) {
        // Stripe rejects login links for accounts that have not finished
        // onboarding; returning the reason beats surfacing a raw Stripe error.
        return json({ error: "Finish connecting your account first.", code: "onboarding_incomplete" }, 409);
      }

      // Login links are an EXPRESS-only API. These accounts are created with
      // dashboard:"full" (the tenant pays its own Stripe fees, which express
      // forbids), so there is no link to mint. Rather than return a broken URL,
      // say so in a form the UI can act on and hand back the address the tenant
      // signs into with their own Stripe credentials.
      // Answered directly, without calling Stripe.
      //
      // createLoginLink is Express-only and these accounts are dashboard:"full",
      // so the call can never succeed — and wrapping it in a catch-all turned
      // EVERY failure, including a genuine outage or an auth problem, into the
      // same cheerful "use your own login" 409. A call that cannot succeed
      // should not be made, and a catch that cannot distinguish causes should
      // not exist.
      return json(
        {
          error: "Sign in to Stripe with your own Stripe login.",
          code: "login_link_unsupported",
          dashboard_url: STRIPE_DASHBOARD_URL,
        },
        409,
      );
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
