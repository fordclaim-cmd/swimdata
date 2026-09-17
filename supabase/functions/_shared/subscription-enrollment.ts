/**
 * RECORDING A MONTHLY-BILLING ENROLLMENT, FOR THE TENANT IT BELONGS TO.
 *
 * IP-06. The monthly-billing invite is a Stripe Checkout session in
 * subscription mode, and the link goes to the homeowner. Only
 * save_subscription_result ever wrote customer_subscriptions for it, and only
 * Payments.tsx called that, for a signed-in office user who landed on the
 * office page the session returned to. A homeowner never lands there, and the
 * webhook had no subscription branch, so a completed enrollment billed monthly
 * at Stripe and never appeared in the CRM. Every save also created a new
 * Product and Price for the property.
 *
 * On top of that, the pinned 2025-08-27.basil API moved current_period_start
 * and current_period_end from the Subscription onto its items. Every writer
 * computed `new Date(sub.current_period_start * 1000).toISOString()`, which
 * throws RangeError on undefined, so even the office path recorded nothing,
 * after Stripe had already started billing.
 *
 * stripe-webhook records enrollments from Checkout now, and these are the
 * decisions it and manage-invoices share. No imports, like invoice-payable.ts,
 * so src/test/edge-money/subscription-enrollment.test.ts can test it directly.
 */

/** metadata.type on every Checkout session and subscription an enrollment invite creates. */
export const SUBSCRIPTION_INVITE_TYPE = "subscription_invite";

export type SubStatus = "active" | "past_due" | "paused" | "cancelled";

/**
 * Stripe's subscription vocabulary is not this schema's.
 *
 * `customer_subscriptions.status` is the enum sub_status, whose members are
 * (active, past_due, paused, cancelled) — British spelling, four values.
 * Stripe's are (active, trialing, past_due, unpaid, incomplete,
 * incomplete_expired, canceled, paused) — American spelling, eight values.
 * Every place manage-invoices wrote Stripe's value straight through, or wrote
 * the literal "canceled", Postgres answered 22P02 and rejected the ENTIRE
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
const SUB_STATUS_BY_STRIPE: Record<string, SubStatus> = {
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

export function toSubStatus(stripeStatus: string | null | undefined): SubStatus | null {
  return (stripeStatus && SUB_STATUS_BY_STRIPE[stripeStatus]) || null;
}

/** The parts of a Stripe Subscription these decisions read. Loose on purpose: API versions move fields. */
export interface SubscriptionLike {
  status?: string | null;
  current_period_start?: number | null;
  current_period_end?: number | null;
  items?: {
    data?: Array<{
      current_period_start?: number | null;
      current_period_end?: number | null;
      quantity?: number | null;
      price?: { id?: string | null; unit_amount?: number | null } | null;
    }> | null;
  } | null;
}

const unixToIso = (value: unknown): string | null => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const d = new Date(value * 1000);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

/**
 * The current billing period. The basil API keeps it on each item; older
 * versions kept it on the subscription. Never throws: a subscription that
 * exists at Stripe is recorded with no period rather than not recorded.
 */
export function subscriptionPeriod(sub: SubscriptionLike | null | undefined): { start: string | null; end: string | null } {
  const item = sub?.items?.data?.find((i) => i && (i.current_period_start != null || i.current_period_end != null));
  return {
    start: unixToIso(item?.current_period_start) ?? unixToIso(sub?.current_period_start),
    end: unixToIso(item?.current_period_end) ?? unixToIso(sub?.current_period_end),
  };
}

/**
 * What the subscription bills each period, in cents: every item's price times
 * its quantity. A price with no unit_amount (tiered or metered) cannot be
 * summed, so the amount the invite was created for is used instead.
 */
export function subscriptionMonthlyCents(sub: SubscriptionLike | null | undefined, fallbackCents: number): number {
  const items = sub?.items?.data ?? [];
  if (items.length === 0) return fallbackCents;
  let total = 0;
  for (const item of items) {
    const unit = item?.price?.unit_amount;
    if (typeof unit !== "number" || !Number.isSafeInteger(unit)) return fallbackCents;
    const quantity = typeof item.quantity === "number" && Number.isFinite(item.quantity) ? item.quantity : 1;
    total += unit * quantity;
  }
  return Number.isSafeInteger(total) ? total : fallbackCents;
}

/** The customer_subscriptions fields that come from the Stripe subscription itself. */
export function enrollmentFields(sub: SubscriptionLike, fallbackCents: number) {
  const period = subscriptionPeriod(sub);
  return {
    // status is NOT NULL, so an unmapped value cannot be omitted. past_due is
    // the conservative stand-in: it shows the subscription as needing
    // attention rather than silently "active".
    status: toSubStatus(sub.status) ?? ("past_due" as SubStatus),
    amount: subscriptionMonthlyCents(sub, fallbackCents),
    interval: "month",
    stripe_price_id: sub.items?.data?.[0]?.price?.id ?? null,
    current_period_start: period.start,
    current_period_end: period.end,
  };
}

/**
 * One reusable monthly Price per property and amount. Every save used to create
 * a new Product and Price, so a property enrolled three times left three
 * identical "Monthly Pool Service" Products in the connected account.
 */
export function monthlyServiceLookupKey(locationId: string, amountCents: number): string {
  return `monthly_service_${locationId}_${amountCents}`;
}

/**
 * The id of a Price found under the lookup key that Checkout and
 * subscriptions.create will actually accept at this amount, or null.
 *
 * The product must be expanded and active: an archived product's price fails
 * at Checkout, and it would fail the same way on every later try for this
 * property. An unexpanded product (a bare id) cannot be judged, so it is not
 * reused; the caller creates a fresh price and moves the key onto it.
 */
export function reusableMonthlyPrice(prices: readonly unknown[] | null | undefined, amountCents: number): string | null {
  for (const raw of prices ?? []) {
    const p = (raw && typeof raw === "object" ? raw : {}) as {
      id?: unknown;
      active?: unknown;
      currency?: unknown;
      unit_amount?: unknown;
      recurring?: { interval?: unknown } | null;
      product?: unknown;
    };
    const product = p.product;
    if (
      typeof p.id === "string" &&
      p.active === true &&
      p.currency === "usd" &&
      p.unit_amount === amountCents &&
      p.recurring?.interval === "month" &&
      product !== null &&
      typeof product === "object" &&
      (product as { active?: unknown }).active === true
    ) {
      return p.id;
    }
  }
  return null;
}

export type CheckoutEnrollment =
  | {
    kind: "record";
    companyId: string;
    customerId: string;
    locationId: string;
    subscriptionId: string;
    stripeCustomerId: string | null;
  }
  | { kind: "refuse"; reason: string };

const present = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * Whether a completed Checkout session is an enrollment to record, and for whom.
 *
 * The tenant is the one Stripe stamped on the event (the connected account),
 * never metadata alone: metadata is written by whoever created the session, and
 * on a Connect endpoint that is any tenant on its own account. Every session
 * manage-invoices creates carries company_id, so one that is missing or names
 * another tenant is refused. The caller still re-reads the customer and
 * property inside that tenant before writing anything.
 */
export function enrollmentFromCheckout(args: {
  metadata: Record<string, string | undefined> | null | undefined;
  eventCompanyId: string | null | undefined;
  mode: string | null | undefined;
  subscriptionId: string | null | undefined;
  stripeCustomerId: string | null | undefined;
}): CheckoutEnrollment {
  const md = args.metadata ?? {};
  if (!present(args.eventCompanyId)) {
    return { kind: "refuse", reason: "the event came from no connected account, so its tenant is unknown" };
  }
  if (!present(md.company_id)) return { kind: "refuse", reason: "metadata.company_id is missing" };
  if (md.company_id !== args.eventCompanyId) {
    return { kind: "refuse", reason: `metadata.company_id ${md.company_id} is not the event's tenant ${args.eventCompanyId}` };
  }
  if (args.mode !== "subscription") return { kind: "refuse", reason: `session mode is ${args.mode ?? "missing"}, not subscription` };
  if (!present(args.subscriptionId)) return { kind: "refuse", reason: "the session has no subscription" };
  if (!present(md.customer_id)) return { kind: "refuse", reason: "metadata.customer_id is missing" };
  if (!present(md.location_id)) return { kind: "refuse", reason: "metadata.location_id is missing" };
  return {
    kind: "record",
    companyId: args.eventCompanyId,
    customerId: md.customer_id,
    locationId: md.location_id,
    subscriptionId: args.subscriptionId,
    stripeCustomerId: present(args.stripeCustomerId) ? args.stripeCustomerId : null,
  };
}
