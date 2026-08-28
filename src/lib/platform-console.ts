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
 *    answer.
 *
 * WHERE THE MONEY IS COMPUTED, AND WHY IT IS HERE
 * ----------------------------------------------
 * Prices are single-source-of-truth in src/marketing/plans.ts, which states in
 * as many words that there is exactly one price per plan and it must not be
 * hardcoded anywhere else. That file is a browser module; the platform-console
 * edge function is Deno and cannot import from src/, and mirroring the table
 * into Deno — or into SQL — would create exactly the second copy plans.ts
 * forbids. So the edge function computes NO money at all, and every cents
 * figure on this screen is folded here, over the roster rows the "overview"
 * action already returns. See `rollUpRevenue`.
 *
 * WHAT THAT MONEY IS AND IS NOT
 * -----------------------------
 * LIST price. `companies` stores plan, interval and a subscription id — no
 * price, amount or currency — so a coupon, proration or grandfathered rate is
 * invisible from here. See `REVENUE_NOT_PLUMBED`, which the screen renders
 * alongside the figures rather than hiding in this comment.
 */
import { supabase } from "@/integrations/supabase/client";
import { plans } from "@/marketing/plans";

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
 * The caveat that travels WITH the revenue figures, rendered on the screen
 * rather than living in this comment.
 *
 * This constant used to say revenue could not be shown at all. Its underlying
 * point still stands and is unchanged: `companies` stores plan, interval and a
 * subscription id — no price, amount or currency — so multiplying a plan NAME
 * by a hard-coded number would be a guess wearing a dollar sign. What changed
 * is only the conclusion. plans.ts is now the single source of truth for price,
 * so LIST-price MRR is derivable honestly; what remains underivable is what
 * Stripe actually charged. That gap is where a revenue dashboard normally
 * starts lying, so it is stated next to the number instead of assumed away.
 */
export const REVENUE_NOT_PLUMBED =
  "Revenue here is LIST price from the plan table — no price, amount or currency is stored against a company, so a coupon, proration or grandfathered rate would not appear. It is what these plans cost, not necessarily what Stripe charged.";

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

// ── which tenants are ours and which are seeded ──────────────────────────────

/**
 * One tenant's identity marker.
 *
 * `is_fixture` is decided in ONE place — the edge function, from
 * companies.slug — because scripts/seed-platform-tenants.sql prefixes every row
 * it creates with "seed-" and deletes exactly `slug like 'seed-%'` on undo. The
 * seeded names read like real pool companies, so the slug is the marker and the
 * name is not.
 */
export interface PlatformFixtureFlag {
  company_id: string;
  /** companies.slug. */
  slug: string | null;
  /** slug starts with "seed-". Decided server-side; never re-derived here. */
  is_fixture: boolean;
}

export interface PlatformFixtures {
  generatedAt: string;
  companies: PlatformFixtureFlag[];
}

/**
 * The fixture flags, from the same gated edge function as everything else.
 *
 * A separate call rather than a wider roster: adding a column to
 * platform_company_roster's RETURN TABLE means DROP + CREATE, and widening
 * `PlatformCompany` with a required field would break the object-literal
 * fixtures in both platform console test files. One extra round trip is
 * cheaper than either.
 *
 * If this throws, the caller must render the split as UNAVAILABLE. It must
 * never fall back to "no fixtures", which would silently promote $748 of
 * seeded fiction to fact.
 */
export async function fetchPlatformFixtures(): Promise<PlatformFixtures> {
  const { data, error } = await supabase.functions.invoke("platform-console", {
    body: { action: "fixtures" },
  });
  if (error) {
    const status = errorStatus(error);
    if (status === 401 || status === 403) throw new PlatformForbiddenError();
    throw error;
  }
  const payload = data as PlatformFixtures | null;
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

// ── the money layer ──────────────────────────────────────────────────────────
//
// Integer cents end to end. Nothing below divides except `formatCents`, which
// only ever runs at render time.

/**
 * What one tenant contributes per month at LIST price, in integer cents.
 *
 * Returns null — never 0 — when the plan id is not in the plan table. That
 * distinction is the whole point: `getPlan()` falls back to the FREE plan for
 * an unrecognised id (plans.ts), which would silently price an unknown plan at
 * $0 and hide a real tenant inside a correct-looking total. That is this
 * codebase's defining bug class, so this looks the id up strictly.
 *
 * plans.ts `annualPrice` is ALREADY the per-month equivalent of the annual
 * rate (growth: 79 monthly, 65 annually = $780/yr). It is NOT divided by 12.
 */
export function planMonthlyCents(planId: string, interval: string): number | null {
  const plan = plans.find((p) => p.id === planId);
  if (!plan) return null;
  return (interval === "year" ? plan.annualPrice : plan.price) * 100;
}

/** Display only. Never feed the result of this back into arithmetic. */
export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/**
 * One plan's share of the book, by tenants AND by revenue.
 *
 * Both matter and they disagree: a plan with many tenants and little revenue is
 * a different problem from the reverse. Today starter has 4 tenants and 0
 * payers — its only subscriber is past due — which a tenant-count-only mix
 * would not show.
 */
export interface PlanMixRow {
  planId: string;
  planLabel: string;
  monthlyCount: number;
  yearlyCount: number;
  payingCount: number;
  /** Integer cents contributed to MRR by this plan's PAYING tenants. 0 when !priced. */
  mrrCents: number;
  /** False when planId is not in the plan table — render "Not priced", never $0. */
  priced: boolean;
}

export interface PlatformRevenue {
  /** Sum of list-price monthly cents over lifecycle_state === 'paying'. */
  mrrCents: number;
  /** mrrCents * 12. Nothing else — no annualised trials, no pipeline, no bookings. */
  arrCents: number;
  /** null when nobody is paying. Render an em dash, never $0.00. */
  arpaCents: number | null;
  payingCount: number;

  /** Live trials, at list price. The forward book. */
  trialPipelineCents: number;
  trialsEndingWithin7DaysCents: number;
  /** Trials that lapsed without converting. Revenue that was in reach. */
  trialsLostCents: number;

  /** past_due + suspended. Churn that has not happened yet. */
  atRiskCents: number;
  atRiskCount: number;

  /** Dollars deliberately EXCLUDED from mrrCents, so the tiles reconcile. */
  activeWithoutSubscriptionCents: number;

  churn30dCount: number;
  churn90dCount: number;
  churnedMrr30dCents: number;

  /**
   * Tenants whose companies.plan is absent from the plan table. Their
   * contribution to every figure above is EXCLUDED, not zero, and the count is
   * surfaced so the omission is stated rather than silent.
   */
  unpricedPlanCount: number;
  unpricedPlanIds: string[];

  planMix: PlanMixRow[];
}

/**
 * The money, folded from the roster the edge function already returns.
 *
 * PAYING is `lifecycle_state === 'paying'` and nothing else. That state is
 * defined once, in the CASE inside public.platform_company_roster
 * (status = 'active' AND stripe_subscription_id IS NOT NULL), and reusing it
 * here means these figures cannot drift from the SQL. `companies.plan` is not
 * part of the test: the plan is what a tenant buys, status + subscription is
 * whether they bought it. Filtering on status alone would today count one extra
 * $79 tenant that has never touched Stripe.
 *
 * Deliberately NOT computed here, because there is no history to compute them
 * from: trial-to-paid conversion rate, churn RATE, net revenue retention,
 * expansion/contraction MRR, LTV, CAC, payback. Each needs the paying
 * population at a point in the PAST; `companies` holds current state only, and
 * activity_log carries no billing events. A rate invented from today's roster
 * would be indistinguishable from a measured one at a glance.
 */
export function rollUpRevenue(rows: PlatformCompany[], now: Date = new Date()): PlatformRevenue {
  const cutoff30 = now.getTime() - 30 * DAY_MS;
  const cutoff90 = now.getTime() - 90 * DAY_MS;

  const centsOf = (r: PlatformCompany) => planMonthlyCents(r.plan, r.plan_interval);

  /** Sums list price over a subset, skipping — never zeroing — unpriced plans. */
  const sumCents = (predicate: (r: PlatformCompany) => boolean) =>
    rows.reduce((sum, r) => (predicate(r) ? sum + (centsOf(r) ?? 0) : sum), 0);

  const isPaying = (r: PlatformCompany) => r.lifecycle_state === "paying";
  const canceledSince = (r: PlatformCompany, at: number) =>
    r.canceled_at !== null && Date.parse(r.canceled_at) >= at;

  const payingCount = rows.filter(isPaying).length;
  const mrrCents = sumCents(isPaying);

  const unpricedPlanIds = [
    ...new Set(rows.filter((r) => centsOf(r) === null).map((r) => r.plan)),
  ].sort();

  // Plan mix over ALL tenants, in plan-table order, then any plan id the table
  // does not know. A plan present in plans.ts with zero tenants still gets a
  // row, so the table's shape does not change as tenants come and go.
  const mixFor = (planId: string, planLabel: string, priced: boolean): PlanMixRow => {
    const of = rows.filter((r) => r.plan === planId);
    return {
      planId,
      planLabel,
      monthlyCount: of.filter((r) => r.plan_interval !== "year").length,
      yearlyCount: of.filter((r) => r.plan_interval === "year").length,
      payingCount: of.filter(isPaying).length,
      mrrCents: priced
        ? of.reduce((sum, r) => (isPaying(r) ? sum + (centsOf(r) ?? 0) : sum), 0)
        : 0,
      priced,
    };
  };

  const planMix: PlanMixRow[] = [
    ...plans.map((p) => mixFor(p.id, p.name, true)),
    ...unpricedPlanIds.map((id) => mixFor(id, id, false)),
  ];

  return {
    mrrCents,
    arrCents: mrrCents * 12,
    // An em dash, not $0.00: "no paying tenants" and "paying tenants worth
    // nothing" are different facts and must not render the same.
    arpaCents: payingCount === 0 ? null : Math.round(mrrCents / payingCount),
    payingCount,

    trialPipelineCents: sumCents((r) => r.lifecycle_state === "trialing"),
    // lifecycle_state, not a raw date comparison, so a just-lapsed trial falls
    // into trial_expired and is never counted in both buckets.
    trialsEndingWithin7DaysCents: sumCents(
      (r) =>
        r.lifecycle_state === "trialing" &&
        r.trial_days_remaining !== null &&
        r.trial_days_remaining <= 7,
    ),
    trialsLostCents: sumCents((r) => r.lifecycle_state === "trial_expired"),

    atRiskCents: sumCents(
      (r) => r.lifecycle_state === "past_due" || r.lifecycle_state === "suspended",
    ),
    atRiskCount: rows.filter(
      (r) => r.lifecycle_state === "past_due" || r.lifecycle_state === "suspended",
    ).length,

    activeWithoutSubscriptionCents: sumCents(
      (r) => r.lifecycle_state === "active_without_subscription",
    ),

    // Counts and dollars only. There is deliberately no churn RATE: the
    // denominator would be the paying population at the START of the window,
    // and no history exists to reconstruct it. 1/10 = "10% monthly churn" is
    // arithmetic, not measurement.
    churn30dCount: rows.filter((r) => canceledSince(r, cutoff30)).length,
    churn90dCount: rows.filter((r) => canceledSince(r, cutoff90)).length,
    churnedMrr30dCents: sumCents((r) => canceledSince(r, cutoff30)),

    unpricedPlanCount: rows.filter((r) => centsOf(r) === null).length,
    unpricedPlanIds,

    planMix,
  };
}

/**
 * Split the roster into real customers and seeded fixtures.
 *
 * `unmatched` is its own bucket rather than being folded into either: a tenant
 * the fixtures call did not return is a tenant we cannot vouch for, and
 * guessing in the "real" direction is how a $748 headline of pure fiction gets
 * presented as revenue.
 */
export function splitByFixture(
  rows: PlatformCompany[],
  flags: PlatformFixtureFlag[],
): { real: PlatformCompany[]; fixture: PlatformCompany[]; unmatched: PlatformCompany[] } {
  const byId = new Map(flags.map((f) => [f.company_id, f.is_fixture]));
  const real: PlatformCompany[] = [];
  const fixture: PlatformCompany[] = [];
  const unmatched: PlatformCompany[] = [];

  for (const row of rows) {
    const flag = byId.get(row.company_id);
    if (flag === undefined) unmatched.push(row);
    else if (flag) fixture.push(row);
    else real.push(row);
  }
  return { real, fixture, unmatched };
}

// ── ordering: by what needs attention, never alphabetically ──────────────────

export type AttentionTone = "critical" | "warning" | "neutral" | "good";

export interface Attention {
  /** Lower sorts first. */
  rank: number;
  reason: string;
  tone: AttentionTone;
}

/**
 * A tenant with staff whose LAST RECORDED activity is this old reads as quiet.
 *
 * It measures from a recorded activity, so it needs one. A tenant that has
 * never written an activity_log row has no clock to run — see `attentionOf`,
 * which reads that as no signal rather than as silence.
 */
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
 * deadline, then a tenant we watched go quiet. A healthy paying customer sorts
 * last — nobody opens this screen to look at them — and so does a tenant we
 * have no activity signal for, because not having looked is not a finding.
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
  //
  // MEASURED SILENCE ONLY. `quietFor` is null when activity_log holds no row for
  // this tenant at all, which today is true of all but two of them — the table
  // is not written from most of the app. A null therefore means "we recorded
  // nothing", not "they stopped", and folding the two together is what put a
  // warning badge on every paying account at rank 5. Rank 5 is reserved for a
  // tenant we watched go silent; the no-signal case is handled at the bottom.
  if (row.active_user_count > 0 && quietFor !== null && quietFor >= QUIET_AFTER_DAYS) {
    return { rank: 5, reason: `Quiet for ${quietFor} days`, tone: "warning" };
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

  // Staff on the account and not one activity_log row behind them. That is a
  // hole in what we log, so it is named rather than dressed up as a finding.
  //
  // It shares rank 8 with a healthy paying tenant ON PURPOSE: an absence of
  // evidence must not sort above an observed problem, and the ranks between
  // here and `quiet` above are already spoken for by states we have actually
  // measured. Neutral tone for the same reason — nothing here is a warning.
  if (row.active_user_count > 0 && quietFor === null) {
    return { rank: 8, reason: "No signal", tone: "neutral" };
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
