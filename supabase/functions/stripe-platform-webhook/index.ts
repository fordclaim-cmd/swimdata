/**
 * Platform billing webhook — Stripe tells us about pool companies' OnePolerApp
 * subscriptions.
 *
 * DELIBERATELY SEPARATE from `stripe-webhook`, which handles homeowners paying
 * pool companies. Two endpoints, two signing secrets, two event streams. They
 * share only the `stripe_webhook_events` dedup table, distinguished by
 * `source`, because Stripe event ids are globally unique.
 *
 * This is the ONLY place a company becomes paid. `create-subscription-checkout`
 * returns a URL and nothing more — the browser's return trip is not proof of
 * payment and is never trusted.
 *
 * Env:
 *   STRIPE_SECRET_KEY                  platform account key
 *   STRIPE_PLATFORM_WEBHOOK_SECRET     signing secret for THIS endpoint only
 *   STRIPE_PRICE_{PLAN}_{INTERVAL}     to map a price id back to a plan
 *
 * config.toml must pin verify_jwt = false: Stripe has no Supabase JWT. The
 * signature check below is the authentication.
 */
import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";

// Constructed lazily. Stripe v18 throws "Neither apiKey nor config.authenticator
// provided" when handed an empty string, and at module scope that crash takes the
// whole worker down with an opaque 500 before any handler runs — which is exactly
// what happened when STRIPE_SECRET_KEY was unset. Built per request instead, so a
// missing secret is a clear error response rather than a dead function.
let _stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (_stripe) return _stripe;
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  _stripe = new Stripe(key, { apiVersion: "2025-08-27.basil" });
  return _stripe;
}

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

/** Stripe subscription status -> companies.status (US spelling, matches the CHECK). */
function mapStatus(stripeStatus: string): string {
  switch (stripeStatus) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "past_due":
    case "unpaid":
    case "incomplete":
      return "past_due";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    case "paused":
      return "suspended";
    default:
      console.warn(`unmapped stripe subscription status "${stripeStatus}"`);
      return "past_due";
  }
}

/** Reverse the STRIPE_PRICE_* env map so a price id yields a plan + interval. */
function planFromPrice(priceId: string | null | undefined): { plan: string; interval: string } | null {
  if (!priceId) return null;
  for (const plan of ["starter", "growth"]) {
    for (const interval of ["month", "year"]) {
      const key = `STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`;
      if (Deno.env.get(key) === priceId) return { plan, interval };
    }
  }
  console.warn(`price ${priceId} matches no STRIPE_PRICE_* secret`);
  return null;
}

/**
 * Find the tenant this event is about.
 * Prefer explicit metadata; fall back to the stored customer id.
 */
async function resolveCompanyId(
  metadata: Record<string, string> | null | undefined,
  customerId: string | null | undefined,
): Promise<string | null> {
  const fromMeta = metadata?.company_id;
  if (fromMeta) return fromMeta;
  if (!customerId) return null;
  const { data, error } = await supabase
    .from("companies")
    .select("id")
    .eq("stripe_platform_customer_id", customerId)
    .maybeSingle();
  // Returning null on a failed read makes the caller log "could not be matched
  // to a company" and drop a subscription state change — a cancellation or a
  // reactivation the tenant paid for. Throwing instead reaches the handler's
  // catch, which clears the dedup row so Stripe's redelivery can actually run.
  if (error) throw new Error(`company lookup for stripe customer ${customerId} failed: ${error.message}`);
  return (data?.id as string) ?? null;
}

async function applySubscription(sub: Stripe.Subscription, companyIdHint?: string | null) {
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  const companyId =
    companyIdHint ??
    (await resolveCompanyId(sub.metadata as Record<string, string>, customerId));

  if (!companyId) {
    console.error(`subscription ${sub.id} could not be matched to a company`);
    return;
  }

  const priceId = sub.items?.data?.[0]?.price?.id;
  const mapped = planFromPrice(priceId);
  const periodEnd = (sub as unknown as { current_period_end?: number }).current_period_end;

  const update: Record<string, unknown> = {
    stripe_subscription_id: sub.id,
    stripe_platform_customer_id: customerId,
    status: mapStatus(sub.status),
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    canceled_at: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
  };

  // Only move the plan when we can identify the price. An unrecognised price
  // must not silently downgrade a paying customer to free.
  if (mapped) {
    update.plan = mapped.plan;
    update.plan_interval = mapped.interval;
  }

  // A cancelled subscription drops the tenant back to the free tier rather
  // than locking them out — their data stays readable within free limits.
  if (update.status === "canceled") {
    update.plan = "free";
  }

  const { error } = await supabase.from("companies").update(update).eq("id", companyId);
  if (error) {
    console.error(`failed to update company ${companyId}`, error);
    throw new Error(`failed to update company ${companyId}: ${error.message}`);
  }
  console.log(`company ${companyId} -> ${update.status} / ${update.plan ?? "(plan unchanged)"}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });

  // Two distinct failures, reported distinctly. Collapsing them into one
  // "Webhook secret not configured" message meant a perfectly configured
  // endpoint answered an unsigned request by blaming its own config -- which
  // sends whoever is debugging to the secrets page instead of to the caller.
  const webhookSecret = Deno.env.get("STRIPE_PLATFORM_WEBHOOK_SECRET");
  if (!webhookSecret) {
    console.error("STRIPE_PLATFORM_WEBHOOK_SECRET is not set");
    return new Response("Webhook secret not configured", { status: 500 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    // A client error: genuine Stripe deliveries always carry this header.
    console.warn("Request had no stripe-signature header");
    return new Response("Missing stripe-signature header", { status: 400 });
  }

  const body = await req.text();

  let event: Stripe.Event;
  try {
    event = await getStripe().webhooks.constructEventAsync(body, signature, webhookSecret);
  } catch (err) {
    // Fail closed: an unverified body is not from Stripe.
    console.error("Signature verification failed:", err instanceof Error ? err.message : err);
    return new Response("Invalid signature", { status: 400 });
  }

  // Idempotency: claim the event id first. A duplicate delivery short-circuits.
  //
  // `payload` is stored for the same reason the customer webhook stores it
  // (see stripe-webhook/index.ts): without the body, an event that verified,
  // returned 200 and changed nothing is undiagnosable afterwards. That is not
  // hypothetical here -- evt_1U7lyGS2gQNLFGtbKvRe47J7, a
  // checkout.session.completed for Swimdata Demo Co on 2026-08-24, produced no
  // subscription and cannot now be explained, because this line discarded it.
  //
  // This webhook carries OUR OWN revenue, so it had the weaker evidence of the
  // two. Storing the body also makes trial-to-paid conversion observable going
  // forward -- until now the platform kept only current state and no history,
  // so a conversion rate was not merely unmeasured but unmeasurable.
  //
  // Retention is already handled: prune_stripe_webhook_payloads() nulls
  // payloads older than 30 days on this table while keeping the event id
  // forever, so the idempotency claim still holds against a late redelivery.
  const { error: dedupError } = await supabase
    .from("stripe_webhook_events")
    .insert({
      event_id: event.id,
      event_type: event.type,
      source: "platform",
      payload: event as unknown as Record<string, unknown>,
    });

  if (dedupError) {
    if (dedupError.code === "23505") {
      console.log(`Duplicate event ${event.id} ignored`);
      return new Response(JSON.stringify({ received: true, duplicate: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    console.error("Failed to record webhook event:", dedupError);
    return new Response(JSON.stringify({ error: "dedup store unavailable" }), { status: 500 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode !== "subscription") break;

        const companyId =
          (session.metadata?.company_id as string) ||
          session.client_reference_id ||
          null;

        const subId = typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id;

        if (!subId) {
          console.error(`checkout session ${session.id} has no subscription`);
          break;
        }
        // Re-fetch: the session's embedded subscription is not expanded, and we
        // want authoritative status/price/period rather than what the browser saw.
        const sub = await getStripe().subscriptions.retrieve(subId);
        await applySubscription(sub, companyId);
        break;
      }

      // ── CONNECT: a tenant's own Stripe account changed state ──
      //
      // Fires when a pool company finishes (or fails) onboarding. These flags
      // gate whether the app will take card payments at all, so they must
      // follow Stripe's verdict rather than our optimism -- an account can
      // exist for days with charges still disabled while identity checks run.
      //
      // Requires this endpoint to have "listen to events on connected accounts"
      // enabled in the Stripe dashboard; without it this case never fires and
      // tenants stay stuck at "pending" until they reload the Payments page,
      // which refreshes from Stripe directly.
      case "account.updated": {
        const acct = event.data.object as Stripe.Account;

        // metadata.company_id is stamped at creation; the account id lookup is
        // the fallback for any account created outside this flow.
        let companyId = (acct.metadata?.company_id as string) || null;
        if (!companyId) {
          const { data, error } = await supabase
            .from("companies")
            .select("id")
            .eq("stripe_connect_account_id", acct.id)
            .maybeSingle();
          // Same reasoning as resolveCompanyId: a failed lookup that reads as
          // "matched no company" leaves connect_charges_enabled stale, and the
          // tenant sees onboarding stuck at pending with nothing in the log.
          if (error) throw new Error(`company lookup for connect account ${acct.id} failed: ${error.message}`);
          companyId = (data?.id as string) ?? null;
        }

        if (!companyId) {
          console.error(`account.updated for ${acct.id} matched no company`);
          break;
        }

        const { error } = await supabase
          .from("companies")
          .update({
            connect_charges_enabled: acct.charges_enabled === true,
            connect_payouts_enabled: acct.payouts_enabled === true,
          })
          .eq("id", companyId);

        if (error) {
          console.error(`failed to update connect flags for ${companyId}`, error);
          throw new Error(`failed to update connect flags for ${companyId}: ${error.message}`);
        }
        console.log(
          `company ${companyId} connect -> charges=${acct.charges_enabled} payouts=${acct.payouts_enabled}`,
        );
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        await applySubscription(event.data.object as Stripe.Subscription);
        break;
      }

      case "invoice.paid":
      case "invoice.payment_succeeded":
      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = (invoice as unknown as { subscription?: string | { id: string } }).subscription;
        const id = typeof subId === "string" ? subId : subId?.id;
        if (!id) break;
        // Let the subscription object be the source of truth for status rather
        // than inferring it from the invoice.
        const sub = await getStripe().subscriptions.retrieve(id);
        await applySubscription(sub);
        break;
      }

      default:
        console.log(`Unhandled platform event: ${event.type}`);
    }

    // Record which tenant the event resolved to, for support and audit.
    const obj = event.data.object as { metadata?: Record<string, string>; customer?: string | { id: string } };
    const customerId = typeof obj.customer === "string" ? obj.customer : obj.customer?.id;
    const companyId = await resolveCompanyId(obj.metadata, customerId);
    if (companyId) {
      await supabase
        .from("stripe_webhook_events")
        .update({ company_id: companyId })
        .eq("event_id", event.id);
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error(`Error handling ${event.type} (${event.id}):`, err);
    // 500 so Stripe retries. The dedup row already exists, so a retry would be
    // swallowed as a duplicate — remove it so the retry can actually run.
    await supabase.from("stripe_webhook_events").delete().eq("event_id", event.id);
    return new Response(JSON.stringify({ error: "handler failed" }), { status: 500 });
  }
});
