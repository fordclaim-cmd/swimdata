import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";

/**
 * A Stripe client bound to ONE tenant's connected account.
 *
 * Customer money (a homeowner paying a pool company) must never touch the
 * platform account. Before Connect, all 81 Stripe call sites in this project
 * used the platform client, so every tenant's revenue landed in ours -- with
 * the money-transmission, 1099 and chargeback consequences that implies.
 *
 * The obvious migration was to pass `{ stripeAccount }` at all 81 sites. That
 * is a bad trade: the failure mode of MISSING one is silent, and the symptom
 * (money in the wrong account) shows up in accounting weeks later, not in a
 * stack trace. So the account is bound to the CLIENT instead, and the call
 * sites are left alone.
 *
 * Fail-closed by construction: a company that has not finished onboarding
 * cannot produce a client at all, so there is no code path that charges a card
 * without a destination.
 *
 * PLATFORM billing (a pool company paying US for their subscription) is the
 * opposite case and must keep using the plain platform client -- see
 * create-subscription-checkout and stripe-platform-webhook. Do not route those
 * through here.
 */

export class ConnectNotReadyError extends Error {
  readonly code: "not_connected" | "charges_disabled" | "no_stripe_key";
  readonly status = 409;

  constructor(code: ConnectNotReadyError["code"], message: string) {
    super(message);
    this.name = "ConnectNotReadyError";
    this.code = code;
  }
}

/**
 * Keys stripe-node recognises as RequestOptions rather than request params.
 *
 * This list is why appending an options object is safe. stripe-node inspects
 * the LAST argument and treats it as options only when every key is one of
 * these, so `retrieve(id, {stripeAccount})` is not mistaken for
 * `retrieve(id, params)`. If the caller already passed options we merge into a
 * copy instead of appending a second object -- appending would demote theirs to
 * the params position and silently drop it.
 */
const REQUEST_OPTION_KEYS = new Set([
  "apiKey", "api_key", "idempotencyKey", "idempotency_key",
  "stripeAccount", "stripe_account", "stripeVersion", "apiVersion",
  "stripeContext", "host", "maxNetworkRetries", "timeout", "additionalHeaders",
]);

function isRequestOptions(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((k) => REQUEST_OPTION_KEYS.has(k));
}

/** Adds `stripeAccount` to a call's options, merging rather than clobbering. */
function withAccount(args: unknown[], stripeAccount: string): unknown[] {
  const next = [...args];
  const last = next[next.length - 1];
  if (isRequestOptions(last)) {
    next[next.length - 1] = { ...(last as object), stripeAccount };
  } else {
    next.push({ stripeAccount });
  }
  return next;
}

/**
 * `webhooks` verifies signatures locally and never makes an API call, so
 * injecting an account there is meaningless. `oauth` and internal underscore
 * properties are likewise platform-level.
 */
function isPassThrough(prop: string): boolean {
  return prop.startsWith("_") || prop === "webhooks" || prop === "oauth";
}

/** Wraps a Stripe instance so every API call runs against `stripeAccount`. */
export function bindStripeToAccount(stripe: Stripe, stripeAccount: string): Stripe {
  const resourceCache = new Map<string, unknown>();

  return new Proxy(stripe, {
    get(target, prop, receiver) {
      const key = String(prop);
      const value = Reflect.get(target, prop, receiver);

      if (isPassThrough(key) || typeof value !== "object" || value === null) {
        return typeof value === "function" ? value.bind(target) : value;
      }

      if (resourceCache.has(key)) return resourceCache.get(key);

      // A resource namespace (stripe.paymentIntents, stripe.checkout, ...).
      // Nested one level so stripe.checkout.sessions is covered too.
      const wrapped = new Proxy(value as object, {
        get(resTarget, resProp, resReceiver) {
          const member = Reflect.get(resTarget, resProp, resReceiver);
          if (typeof member === "function") {
            return (...args: unknown[]) =>
              (member as (...a: unknown[]) => unknown).apply(
                resTarget,
                withAccount(args, stripeAccount),
              );
          }
          if (typeof member === "object" && member !== null && !String(resProp).startsWith("_")) {
            return bindNested(member as object, stripeAccount);
          }
          return member;
        },
      });

      resourceCache.set(key, wrapped);
      return wrapped;
    },
  }) as Stripe;
}

/** Same treatment for a nested namespace such as `checkout.sessions`. */
function bindNested(obj: object, stripeAccount: string): object {
  return new Proxy(obj, {
    get(target, prop, receiver) {
      const member = Reflect.get(target, prop, receiver);
      if (typeof member === "function") {
        return (...args: unknown[]) =>
          (member as (...a: unknown[]) => unknown).apply(
            target,
            withAccount(args, stripeAccount),
          );
      }
      return member;
    },
  });
}

export interface ConnectStatus {
  accountId: string | null;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
}

/** Reads a tenant's Connect state. Never throws for "not set up yet". */
export async function getConnectStatus(
  supabase: SupabaseClient,
  companyId: string,
): Promise<ConnectStatus> {
  const { data, error } = await supabase
    .from("companies")
    .select("stripe_connect_account_id, connect_charges_enabled, connect_payouts_enabled")
    .eq("id", companyId)
    .maybeSingle();

  // "Not set up yet" and "we could not check" produce the same shape here, and
  // callers turn that shape into ConnectNotReadyError — so a failed read tells a
  // fully onboarded tenant to go and finish onboarding. They then check Stripe,
  // find nothing wrong, and have nothing to go on. Refusing the charge is still
  // right; claiming to know why is not.
  if (error) {
    throw new Error(`Could not read Connect status for company ${companyId}: ${error.message}`);
  }

  return {
    accountId: (data?.stripe_connect_account_id as string) ?? null,
    chargesEnabled: data?.connect_charges_enabled === true,
    payoutsEnabled: data?.connect_payouts_enabled === true,
  };
}

/**
 * A Stripe client that charges INTO the tenant's own account.
 *
 * Throws ConnectNotReadyError unless the tenant has completed onboarding and
 * Stripe has confirmed charges are enabled. Callers should surface `code` so
 * the UI can offer the onboarding link rather than a generic failure.
 */
export async function connectedStripe(
  supabase: SupabaseClient,
  companyId: string,
): Promise<Stripe> {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) {
    throw new ConnectNotReadyError("no_stripe_key", "Stripe is not configured on this deployment.");
  }

  const status = await getConnectStatus(supabase, companyId);

  if (!status.accountId) {
    throw new ConnectNotReadyError(
      "not_connected",
      "Connect a Stripe account before taking card payments.",
    );
  }
  // charges_enabled is Stripe's own verdict, not our optimism: an account can
  // exist while KYC is still outstanding, and charging it would fail anyway.
  if (!status.chargesEnabled) {
    throw new ConnectNotReadyError(
      "charges_disabled",
      "Your Stripe account is not finished verifying, so it cannot accept payments yet.",
    );
  }

  const platform = new Stripe(key, { apiVersion: "2025-08-27.basil" });
  return bindStripeToAccount(platform, status.accountId);
}
