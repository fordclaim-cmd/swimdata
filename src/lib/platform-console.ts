/**
 * Platform console — data access and the derivations the screen renders.
 *
 * TWO RULES THIS FILE EXISTS TO KEEP
 * ----------------------------------
 * 1. The browser NEVER queries `companies` (or any tenant table) for this
 *    screen. Everything comes from the `platform-console` edge function, which
 *    verifies the JWT, checks the `platform_admins` allow-list, and calls a
 *    SECURITY DEFINER function whose return type is aggregates. A direct
 *    `.from("companies").select()` would work today for an owner and would
 *    quietly become the cross-tenant hole the design exists to prevent.
 * 2. Every number the screen shows is grounded in a real column. The mapping
 *    is written next to each derivation below, so a reader can check the claim
 *    without re-deriving it. Nothing here invents a metric the database cannot
 *    answer — notably there is no MRR, because no price or amount is stored on
 *    `companies`; see `REVENUE_NOT_PLUMBED`.
 */
import { supabase } from "@/integrations/supabase/client";

/**
 * Derived in SQL by public.platform_company_roster. Restated here because the
 * screen branches on every one of them.
 *
 *   paying                      status='active'   AND stripe_subscription_id IS NOT NULL
 *   active_without_subscription status='active'   AND stripe_subscription_id IS NULL
 *   trialing                    status='trialing' AND trial_ends_at > now()
 *   trial_expired               status='trialing' AND trial_ends_at <= now() (or null)
 *   past_due / canceled / suspended   companies.status verbatim
 */
export type LifecycleState =
  | "paying"
  | "active_without_subscription"
  | "trialing"
  | "trial_expired"
  | "past_due"
  | "canceled"
  | "suspended"
  | "unknown";

/** One row of public.platform_company_roster. Aggregates only, by construction. */
export interface PlatformCompany {
  company_id: string;
  /** companies.name — the SUBSCRIBER's name. Never an end customer's. */
  company_name: string;
  /** companies.created_at — the sign-up date. */
  signed_up_at: string;
  plan: string;
  plan_interval: string;
  /** companies.status, unmassaged. */
  status: string;
  lifecycle_state: LifecycleState;
  trial_ends_at: string | null;
  /** floor((trial_ends_at - now()) / 1 day). Negative once the trial is over. */
  trial_days_remaining: number | null;
  current_period_end: string | null;
  canceled_at: string | null;
  cancel_scheduled: boolean;
  /** companies.stripe_subscription_id IS NOT NULL — half of the PAYING test. */
  has_stripe_subscription: boolean;
  has_stripe_platform_customer: boolean;
  /** count(profiles) where active is distinct from false. */
  active_user_count: number;
  customer_count: number;
  active_customer_count: number;
  /** bodies_of_water join properties, both .active — same rule as company_pool_count(). */
  active_pool_count: number;
  /** max(activity_log.created_at). Null when that tenant has never written one. */
  last_activity_at: string | null;
}

export interface PlatformOverview {
  generatedAt: string;
  companies: PlatformCompany[];
}

/**
 * The edge function also returns a pre-counted `summary` and `signupsByDay`.
 * This screen deliberately counts `companies` itself instead: `lifecycle_state`
 * is defined exactly once, in the CASE expression inside
 * public.platform_company_roster, and counting that field cannot drift away
 * from it. A second set of totals computed somewhere else can.
 */

/**
 * There is no MRR tile and there will not be one until this is true. `companies`
 * stores plan, interval and a subscription id — no price, amount or currency.
 * Multiplying a plan NAME by a hard-coded number would be a guess wearing a
 * dollar sign, on the one screen where a wrong number is most expensive.
 */
export const REVENUE_NOT_PLUMBED =
  "Monthly revenue is not shown because no price or amount is stored against a company — only the plan name, the interval, and whether a Stripe subscription exists. Wiring it needs the subscription's amount from Stripe.";

/** Thrown when the caller is authenticated but not on the platform allow-list. */
export class PlatformForbiddenError extends Error {
  constructor() {
    super("Forbidden");
    this.name = "PlatformForbiddenError";
  }
}

function errorStatus(error: unknown): number | null {
  const context = (error as { context?: { status?: number } } | null)?.context;
  return typeof context?.status === "number" ? context.status : null;
}

/**
 * Is the signed-in user a platform operator?
 *
 * Answers only about the caller themselves, reads no tenant data, and writes
 * no audit row — which is what makes it cheap enough for the navigation to ask
 * on load. It is NOT the access control: the route and the edge function each
 * refuse on their own. A hidden nav item has never been a control, as the
 * technician who was redirected away from /invoices while the API stayed open
 * demonstrated.
 */
export async function checkPlatformAdmin(): Promise<boolean> {
  const { data, error } = await supabase.functions.invoke("platform-console", {
    body: { action: "check" },
  });
  if (error) {
    // 401/403 mean "not an operator". Anything else is a real failure, but the
    // honest answer for this question is still "no" — fail closed.
    return false;
  }
  return !!(data as { isPlatformAdmin?: boolean } | null)?.isPlatformAdmin;
}

export async function fetchPlatformOverview(): Promise<PlatformOverview> {
  const { data, error } = await supabase.functions.invoke("platform-console", {
    body: { action: "overview" },
  });
  if (error) {
    const status = errorStatus(error);
    if (status === 401 || status === 403) throw new PlatformForbiddenError();
    throw error;
  }
  const payload = data as PlatformOverview | null;
  return {
    generatedAt: payload?.generatedAt ?? new Date().toISOString(),
    companies: payload?.companies ?? [],
  };
}

// ── the headline counts ──────────────────────────────────────────────────────

export interface PlatformTotals {
  /** companies rows. Every pool company that has ever signed up. */
  signUpsTotal: number;
  /** companies.created_at within the last 30 days. */
  signUpsLast30Days: number;
  /** lifecycle_state = 'trialing' — trial_ends_at still in the future. */
  trialsActive: number;
  /** Of those, trial_days_remaining <= 7. The follow-up list. */
  trialsEndingWithin7Days: number;
  /** lifecycle_state = 'trial_expired'. The number that actually costs money. */
  trialsExpiredUnconverted: number;
  /** active status AND a real stripe_subscription_id. Nothing else counts. */
  paying: number;
  /** active status with NO subscription behind it. A discrepancy, not revenue. */
  activeWithoutSubscription: number;
  pastDue: number;
  suspended: number;
  canceled: number;
  /** Sum of active_pool_count across every tenant. */
  poolsUnderManagement: number;
  /** Sum of active_user_count across every tenant. */
  seatsInUse: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function rollUp(rows: PlatformCompany[], now: Date = new Date()): PlatformTotals {
  const cutoff = now.getTime() - 30 * DAY_MS;
  const count = (state: LifecycleState) => rows.filter((r) => r.lifecycle_state === state).length;

  return {
    signUpsTotal: rows.length,
    signUpsLast30Days: rows.filter((r) => Date.parse(r.signed_up_at) >= cutoff).length,
    trialsActive: count("trialing"),
    trialsEndingWithin7Days: rows.filter(
      (r) =>
        r.lifecycle_state === "trialing" &&
        r.trial_days_remaining !== null &&
        r.trial_days_remaining <= 7,
    ).length,
    trialsExpiredUnconverted: count("trial_expired"),
    paying: count("paying"),
    activeWithoutSubscription: count("active_without_subscription"),
    pastDue: count("past_due"),
    suspended: count("suspended"),
    canceled: count("canceled"),
    poolsUnderManagement: rows.reduce((sum, r) => sum + (r.active_pool_count || 0), 0),
    seatsInUse: rows.reduce((sum, r) => sum + (r.active_user_count || 0), 0),
  };
}

// ── ordering: by what needs attention, never alphabetically ──────────────────

export type AttentionTone = "critical" | "warning" | "neutral" | "good";

export interface Attention {
  /** Lower sorts first. */
  rank: number;
  reason: string;
  tone: AttentionTone;
}

/** A tenant with staff but no logged activity for this long reads as gone quiet. */
export const QUIET_AFTER_DAYS = 21;

function daysSince(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return Math.floor((now.getTime() - parsed) / DAY_MS);
}

/**
 * Why this row is worth looking at, and how urgently.
 *
 * The order is the product decision, stated once, here: money already lost,
 * then money about to be lost, then a discrepancy in our own records, then a
 * deadline, then a tenant going quiet. A healthy paying customer sorts last —
 * nobody opens this screen to look at them.
 */
export function attentionOf(row: PlatformCompany, now: Date = new Date()): Attention {
  const quietFor = daysSince(row.last_activity_at, now);

  switch (row.lifecycle_state) {
    case "trial_expired":
      return { rank: 1, reason: "Trial ended without converting", tone: "critical" };
    case "past_due":
      return { rank: 2, reason: "Payment past due", tone: "critical" };
    case "suspended":
      return { rank: 2, reason: "Account suspended", tone: "critical" };
    case "unknown":
      return { rank: 2, reason: `Unrecognised status "${row.status}"`, tone: "critical" };
    case "active_without_subscription":
      return {
        rank: 3,
        reason: "Marked active with no Stripe subscription",
        tone: "warning",
      };
    default:
      break;
  }

  if (
    row.lifecycle_state === "trialing" &&
    row.trial_days_remaining !== null &&
    row.trial_days_remaining <= 7
  ) {
    const d = row.trial_days_remaining;
    return {
      rank: 4,
      reason: d <= 0 ? "Trial ends today" : `Trial ends in ${d} day${d === 1 ? "" : "s"}`,
      tone: "warning",
    };
  }

  // Usage collapse, but only where there is usage to collapse: a tenant with no
  // staff has no activity to miss, and flagging it would bury the real signal.
  if (row.active_user_count > 0 && (quietFor === null || quietFor >= QUIET_AFTER_DAYS)) {
    return {
      rank: 5,
      reason: quietFor === null ? "No recorded activity yet" : `Quiet for ${quietFor} days`,
      tone: "warning",
    };
  }

  if (row.lifecycle_state === "canceled") {
    return { rank: 6, reason: "Canceled", tone: "neutral" };
  }
  if (row.lifecycle_state === "trialing") {
    const d = row.trial_days_remaining;
    return {
      rank: 7,
      reason: d === null ? "Trial in progress" : `Trial, ${d} days left`,
      tone: "neutral",
    };
  }
  return { rank: 8, reason: "Paying", tone: "good" };
}

/**
 * Attention order, then the soonest deadline, then the newest sign-up.
 *
 * Sorting here rather than in the browser's render pass is deliberate: with
 * three tenants the order is cosmetic, with three hundred it is the only reason
 * the screen is usable, and a stable comparator now means no re-think then.
 */
export function sortByAttention(
  rows: PlatformCompany[],
  now: Date = new Date(),
): PlatformCompany[] {
  return [...rows].sort((a, b) => {
    const ra = attentionOf(a, now).rank;
    const rb = attentionOf(b, now).rank;
    if (ra !== rb) return ra - rb;

    const da = a.trial_days_remaining;
    const db = b.trial_days_remaining;
    if (da !== null && db !== null && da !== db) return da - db;
    if (da !== null && db === null) return -1;
    if (da === null && db !== null) return 1;

    return Date.parse(b.signed_up_at) - Date.parse(a.signed_up_at);
  });
}

// ── labels ───────────────────────────────────────────────────────────────────

export const LIFECYCLE_LABELS: Record<LifecycleState, string> = {
  paying: "Paying",
  active_without_subscription: "Active, no subscription",
  trialing: "Trialing",
  trial_expired: "Trial expired",
  past_due: "Past due",
  canceled: "Canceled",
  suspended: "Suspended",
  unknown: "Unknown",
};
