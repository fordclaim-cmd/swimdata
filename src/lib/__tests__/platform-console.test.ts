import { describe, it, expect } from "vitest";
import {
  attentionOf,
  rollUp,
  sortByAttention,
  QUIET_AFTER_DAYS,
  type LifecycleState,
  type PlatformCompany,
} from "@/lib/platform-console";

const NOW = new Date("2026-08-27T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * DAY).toISOString();

function company(over: Partial<PlatformCompany> & { lifecycle_state: LifecycleState }): PlatformCompany {
  return {
    company_id: over.company_name ?? Math.random().toString(36),
    company_name: "A Pool Co",
    signed_up_at: daysFromNow(-60),
    plan: "growth",
    plan_interval: "month",
    status: "trialing",
    trial_ends_at: null,
    trial_days_remaining: null,
    current_period_end: null,
    canceled_at: null,
    cancel_scheduled: false,
    has_stripe_subscription: false,
    has_stripe_platform_customer: false,
    active_user_count: 0,
    customer_count: 0,
    active_customer_count: 0,
    active_pool_count: 0,
    last_activity_at: null,
    ...over,
  };
}

describe("platform console — what counts as paying", () => {
  it("counts a tenant as paying only when status is active AND a Stripe subscription exists", () => {
    const rows = [
      company({ lifecycle_state: "paying", status: "active", has_stripe_subscription: true }),
      company({
        lifecycle_state: "active_without_subscription",
        status: "active",
        has_stripe_subscription: false,
      }),
    ];
    const totals = rollUp(rows, NOW);
    expect(totals.paying).toBe(1);
    expect(totals.activeWithoutSubscription).toBe(1);
  });

  it("does NOT fold an active-with-no-subscription tenant into paying, and does not drop it", () => {
    // The measured trap: Florida's Best Pools reads status='active' with a
    // current_period_end and no subscription behind it. A screen that counted
    // status alone would report 1 paying customer where there are none.
    const rows = [
      company({
        company_name: "Florida's Best Pools",
        lifecycle_state: "active_without_subscription",
        status: "active",
        has_stripe_subscription: false,
        current_period_end: daysFromNow(26),
      }),
    ];
    const totals = rollUp(rows, NOW);
    expect(totals.paying).toBe(0);
    expect(totals.activeWithoutSubscription).toBe(1);
    // Still present in the roster — visible as its own state, not hidden.
    expect(totals.signUpsTotal).toBe(1);
  });

  it("reports zero paying honestly when nobody is subscribed", () => {
    const rows = [
      company({ lifecycle_state: "trialing", trial_days_remaining: 5 }),
      company({ lifecycle_state: "trialing", trial_days_remaining: 11 }),
      company({ lifecycle_state: "active_without_subscription", status: "active" }),
    ];
    expect(rollUp(rows, NOW).paying).toBe(0);
  });
});

describe("platform console — the three the owner named, plus the one that costs money", () => {
  it("counts sign-ups from created_at, including a 30-day window", () => {
    const rows = [
      company({ lifecycle_state: "trialing", signed_up_at: daysFromNow(-2) }),
      company({ lifecycle_state: "trialing", signed_up_at: daysFromNow(-29) }),
      company({ lifecycle_state: "paying", signed_up_at: daysFromNow(-200) }),
    ];
    const totals = rollUp(rows, NOW);
    expect(totals.signUpsTotal).toBe(3);
    expect(totals.signUpsLast30Days).toBe(2);
  });

  it("separates live trials from trials that lapsed without converting", () => {
    const rows = [
      company({ lifecycle_state: "trialing", trial_days_remaining: 11 }),
      company({ lifecycle_state: "trialing", trial_days_remaining: 3 }),
      company({ lifecycle_state: "trial_expired", trial_days_remaining: -14 }),
      company({ lifecycle_state: "trial_expired", trial_days_remaining: -2 }),
    ];
    const totals = rollUp(rows, NOW);
    expect(totals.trialsActive).toBe(2);
    expect(totals.trialsEndingWithin7Days).toBe(1);
    expect(totals.trialsExpiredUnconverted).toBe(2);
  });

  it("sums pools and seats across every tenant", () => {
    const rows = [
      company({ lifecycle_state: "paying", active_pool_count: 276, active_user_count: 6 }),
      company({ lifecycle_state: "trialing", active_pool_count: 1642, active_user_count: 3 }),
    ];
    const totals = rollUp(rows, NOW);
    expect(totals.poolsUnderManagement).toBe(1918);
    expect(totals.seatsInUse).toBe(9);
  });
});

describe("platform console — attention ordering", () => {
  it("ranks a lapsed trial above every other state", () => {
    expect(attentionOf(company({ lifecycle_state: "trial_expired" }), NOW).rank).toBe(1);
    expect(attentionOf(company({ lifecycle_state: "past_due" }), NOW).rank).toBe(2);
    expect(attentionOf(company({ lifecycle_state: "active_without_subscription" }), NOW).rank).toBe(3);
  });

  it("names the discrepancy rather than showing a generic warning", () => {
    const a = attentionOf(company({ lifecycle_state: "active_without_subscription" }), NOW);
    expect(a.reason).toMatch(/no Stripe subscription/i);
    expect(a.tone).toBe("warning");
  });

  it("surfaces a trial about to end ahead of one with weeks left", () => {
    const soon = attentionOf(
      company({ lifecycle_state: "trialing", trial_days_remaining: 2 }),
      NOW,
    );
    const later = attentionOf(
      company({ lifecycle_state: "trialing", trial_days_remaining: 25 }),
      NOW,
    );
    expect(soon.rank).toBeLessThan(later.rank);
    expect(soon.reason).toBe("Trial ends in 2 days");
  });

  it("flags a tenant that has gone quiet, but only when it has staff to be quiet", () => {
    const quiet = company({
      lifecycle_state: "paying",
      active_user_count: 4,
      last_activity_at: daysFromNow(-(QUIET_AFTER_DAYS + 5)),
    });
    expect(attentionOf(quiet, NOW).rank).toBe(5);

    // Zero seats: there is no activity to miss, so flagging it would be noise.
    const empty = company({ lifecycle_state: "paying", active_user_count: 0, last_activity_at: null });
    expect(attentionOf(empty, NOW).rank).toBe(8);
  });

  it("reads a missing activity_log row as no signal, not as a tenant that went quiet", () => {
    // activity_log is written for a fraction of the tenants, so a null
    // last_activity_at is a gap in what WE record. Treated as silence it put a
    // warning badge on every paying account on the platform at once.
    const noSignal = company({
      lifecycle_state: "paying",
      active_user_count: 4,
      last_activity_at: null,
    });
    const absent = attentionOf(noSignal, NOW);
    expect(absent.reason).toBe("No signal");
    expect(absent.tone).not.toBe("warning");

    const quiet = attentionOf(
      company({
        lifecycle_state: "paying",
        active_user_count: 4,
        last_activity_at: daysFromNow(-(QUIET_AFTER_DAYS + 5)),
      }),
      NOW,
    );
    expect(quiet.reason).toBe(`Quiet for ${QUIET_AFTER_DAYS + 5} days`);
    // A silence we measured outranks an absence of evidence. Never the reverse.
    expect(quiet.rank).toBeLessThan(absent.rank);
  });

  it("sorts a healthy paying account last — nobody opens this screen for those", () => {
    const rows = [
      company({ company_name: "Healthy", lifecycle_state: "paying", active_user_count: 2, last_activity_at: daysFromNow(-1) }),
      company({ company_name: "Trialing", lifecycle_state: "trialing", trial_days_remaining: 20 }),
      company({ company_name: "Lapsed", lifecycle_state: "trial_expired", trial_days_remaining: -3 }),
      company({ company_name: "NoSub", lifecycle_state: "active_without_subscription" }),
    ];
    expect(sortByAttention(rows, NOW).map((r) => r.company_name)).toEqual([
      "Lapsed",
      "NoSub",
      "Trialing",
      "Healthy",
    ]);
  });

  it("breaks ties by the soonest deadline, not alphabetically", () => {
    const rows = [
      company({ company_name: "Zulu", lifecycle_state: "trialing", trial_days_remaining: 1 }),
      company({ company_name: "Alpha", lifecycle_state: "trialing", trial_days_remaining: 6 }),
    ];
    expect(sortByAttention(rows, NOW).map((r) => r.company_name)).toEqual(["Zulu", "Alpha"]);
  });

  it("treats an unrecognised status as something to look at, not something to ignore", () => {
    const a = attentionOf(company({ lifecycle_state: "unknown", status: "weird" }), NOW);
    expect(a.rank).toBe(2);
    expect(a.tone).toBe("critical");
  });

  it("does not mutate the input array", () => {
    const rows = [
      company({ company_name: "A", lifecycle_state: "paying", active_user_count: 1, last_activity_at: daysFromNow(-1) }),
      company({ company_name: "B", lifecycle_state: "trial_expired" }),
    ];
    const before = rows.map((r) => r.company_name);
    sortByAttention(rows, NOW);
    expect(rows.map((r) => r.company_name)).toEqual(before);
  });
});

describe("platform console — empty platform", () => {
  it("returns all-zero totals rather than throwing when nobody has signed up", () => {
    const totals = rollUp([], NOW);
    expect(totals).toMatchObject({
      signUpsTotal: 0,
      signUpsLast30Days: 0,
      trialsActive: 0,
      trialsExpiredUnconverted: 0,
      paying: 0,
      activeWithoutSubscription: 0,
      poolsUnderManagement: 0,
      seatsInUse: 0,
    });
  });
});
