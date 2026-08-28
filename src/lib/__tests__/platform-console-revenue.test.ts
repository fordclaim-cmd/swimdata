/**
 * The money layer of the platform console.
 *
 * These tests exist because every figure here is LIST price folded out of
 * plans.ts, and the two ways that fold can lie quietly are both cheap to pin:
 * pricing an annual tenant at its monthly rate, and valuing an unrecognised
 * plan at $0 instead of excluding it.
 */
import { describe, it, expect } from "vitest";
import {
  planMonthlyCents,
  rollUpRevenue,
  splitByFixture,
  formatCents,
  REVENUE_NOT_PLUMBED,
  type LifecycleState,
  type PlatformCompany,
} from "@/lib/platform-console";
import { plans } from "@/marketing/plans";

const NOW = new Date("2026-08-28T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * DAY).toISOString();

function company(
  over: Partial<PlatformCompany> & { lifecycle_state: LifecycleState },
): PlatformCompany {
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

const paying = (over: Partial<PlatformCompany> = {}) =>
  company({
    lifecycle_state: "paying",
    status: "active",
    has_stripe_subscription: true,
    ...over,
  });

describe("planMonthlyCents — one price per plan, and it comes from plans.ts", () => {
  it("prices every plan in the table from the table, not from a retyped number", () => {
    for (const p of plans) {
      expect(planMonthlyCents(p.id, "month")).toBe(p.price * 100);
      expect(planMonthlyCents(p.id, "year")).toBe(p.annualPrice * 100);
    }
  });

  it("uses annualPrice as-is for a yearly tenant — it is ALREADY per-month", () => {
    // plans.ts documents annualPrice as the USD/month-equivalent when billed
    // annually. Dividing it by 12 would price growth-annual at $5.42/mo.
    const growth = plans.find((p) => p.id === "growth")!;
    expect(planMonthlyCents("growth", "year")).toBe(growth.annualPrice * 100);
    expect(planMonthlyCents("growth", "year")).not.toBe(
      Math.round((growth.annualPrice * 100) / 12),
    );
    expect(planMonthlyCents("growth", "year")).not.toBe(planMonthlyCents("growth", "month"));
  });

  it("returns null — never 0 — for a plan id the table does not know", () => {
    // getPlan() falls back to the FREE plan, which would price an unknown plan
    // at $0 and hide a real tenant inside a correct-looking total.
    expect(planMonthlyCents("enterprise", "month")).toBeNull();
    expect(planMonthlyCents("", "month")).toBeNull();
  });
});

describe("rollUpRevenue — what counts as revenue", () => {
  it("counts only lifecycle_state 'paying', never status alone", () => {
    const rows = [
      paying({ plan: "growth", plan_interval: "month" }),
      // status='active' with no subscription behind it. Real: Florida's Best
      // Pools. A status-only filter would add $79 that nobody is paying.
      company({
        company_name: "Comped",
        lifecycle_state: "active_without_subscription",
        status: "active",
        plan: "growth",
        plan_interval: "month",
      }),
    ];
    const rev = rollUpRevenue(rows, NOW);
    expect(rev.payingCount).toBe(1);
    expect(rev.mrrCents).toBe(7900);
    // Named, not dropped: the tiles have to reconcile against the table.
    expect(rev.activeWithoutSubscriptionCents).toBe(7900);
  });

  it("reproduces the live book: 7 growth/month + 3 growth/year = $748.00 MRR", () => {
    const rows = [
      ...Array.from({ length: 7 }, (_, i) =>
        paying({ company_name: `M${i}`, plan: "growth", plan_interval: "month" }),
      ),
      ...Array.from({ length: 3 }, (_, i) =>
        paying({ company_name: `Y${i}`, plan: "growth", plan_interval: "year" }),
      ),
    ];
    const rev = rollUpRevenue(rows, NOW);
    expect(rev.mrrCents).toBe(74800);
    expect(rev.arrCents).toBe(897600);
    expect(rev.arpaCents).toBe(7480);
  });

  it("reports ARPA as null, not $0.00, when nobody is paying", () => {
    const rev = rollUpRevenue([company({ lifecycle_state: "trialing" })], NOW);
    expect(rev.payingCount).toBe(0);
    expect(rev.mrrCents).toBe(0);
    expect(rev.arpaCents).toBeNull();
  });

  it("excludes an unrecognised plan from the money and says how many were excluded", () => {
    const rows = [
      paying({ company_name: "Known", plan: "growth", plan_interval: "month" }),
      paying({ company_name: "Odd", plan: "enterprise", plan_interval: "month" }),
    ];
    const rev = rollUpRevenue(rows, NOW);
    expect(rev.mrrCents).toBe(7900); // not 7900 + 0-priced-as-free
    expect(rev.unpricedPlanCount).toBe(1);
    expect(rev.unpricedPlanIds).toEqual(["enterprise"]);
    const oddRow = rev.planMix.find((m) => m.planId === "enterprise")!;
    expect(oddRow.priced).toBe(false);
    expect(oddRow.mrrCents).toBe(0);
  });
});

describe("rollUpRevenue — the forward book and the leaks", () => {
  it("values live trials and the 7-day list without double-counting a lapsed one", () => {
    const rows = [
      company({ lifecycle_state: "trialing", plan: "growth", trial_days_remaining: 3 }),
      company({ lifecycle_state: "trialing", plan: "starter", trial_days_remaining: 11 }),
      // Same clock, other side of it: trial_expired, so it belongs to the lost
      // bucket and to neither trial bucket.
      company({ lifecycle_state: "trial_expired", plan: "growth", trial_days_remaining: -2 }),
    ];
    const rev = rollUpRevenue(rows, NOW);
    expect(rev.trialPipelineCents).toBe(7900 + 3900);
    expect(rev.trialsEndingWithin7DaysCents).toBe(7900);
    expect(rev.trialsLostCents).toBe(7900);
  });

  it("puts past_due and suspended together as revenue at risk", () => {
    const rows = [
      company({ lifecycle_state: "past_due", status: "past_due", plan: "starter" }),
      company({ lifecycle_state: "suspended", status: "suspended", plan: "growth" }),
      paying({ company_name: "Fine" }),
    ];
    const rev = rollUpRevenue(rows, NOW);
    expect(rev.atRiskCount).toBe(2);
    expect(rev.atRiskCents).toBe(3900 + 7900);
  });

  it("reports churn as a count and lost dollars, and exposes no rate to compute one from", () => {
    const rows = [
      company({
        lifecycle_state: "canceled",
        status: "canceled",
        plan: "growth",
        canceled_at: daysFromNow(-19),
      }),
      company({
        lifecycle_state: "canceled",
        status: "canceled",
        plan: "starter",
        canceled_at: daysFromNow(-70),
      }),
      paying({ company_name: "Still here" }),
    ];
    const rev = rollUpRevenue(rows, NOW);
    expect(rev.churn30dCount).toBe(1);
    expect(rev.churnedMrr30dCents).toBe(7900);
    expect(rev.churn90dCount).toBe(2);
    // A rate needs the paying population at the START of the window and no
    // history exists to reconstruct it, so none is offered.
    expect(rev).not.toHaveProperty("churnRate");
  });
});

describe("rollUpRevenue — plan mix", () => {
  it("splits tenants by interval and shows which plan actually earns", () => {
    const rows = [
      paying({ company_name: "G1", plan: "growth", plan_interval: "month" }),
      paying({ company_name: "G2", plan: "growth", plan_interval: "year" }),
      // starter's only subscriber is past due — 1 tenant, 0 paying, $0 earned.
      company({ lifecycle_state: "past_due", status: "past_due", plan: "starter" }),
      company({ lifecycle_state: "trialing", plan: "free" }),
    ];
    const mix = rollUpRevenue(rows, NOW).planMix;
    const of = (id: string) => mix.find((m) => m.planId === id)!;

    expect(of("growth")).toMatchObject({
      monthlyCount: 1,
      yearlyCount: 1,
      payingCount: 2,
      mrrCents: 7900 + 6500,
      priced: true,
    });
    expect(of("starter")).toMatchObject({ monthlyCount: 1, payingCount: 0, mrrCents: 0 });
    expect(of("free")).toMatchObject({ monthlyCount: 1, payingCount: 0, mrrCents: 0 });
    // Every plan in the table gets a row, so the shape does not shift as
    // tenants come and go.
    expect(mix.map((m) => m.planId)).toEqual(plans.map((p) => p.id));
  });
});

describe("splitByFixture — never assume a tenant is real", () => {
  const rows = [
    paying({ company_name: "Real", company_id: "a" }),
    paying({ company_name: "Seeded", company_id: "b" }),
    paying({ company_name: "Unknown to the flags", company_id: "c" }),
  ];

  it("separates real customers from seeded fixtures on the server's flag", () => {
    const split = splitByFixture(rows, [
      { company_id: "a", slug: "floridas-best-pools", is_fixture: false },
      { company_id: "b", slug: "seed-tarpon-springs-pool-co", is_fixture: true },
      { company_id: "c", slug: "seed-anchor-point-pools", is_fixture: true },
    ]);
    expect(split.real.map((r) => r.company_id)).toEqual(["a"]);
    expect(split.fixture.map((r) => r.company_id)).toEqual(["b", "c"]);
    expect(split.unmatched).toEqual([]);
  });

  it("puts a tenant the flags did not mention in `unmatched`, not in `real`", () => {
    const split = splitByFixture(rows, [
      { company_id: "a", slug: "floridas-best-pools", is_fixture: false },
      { company_id: "b", slug: "seed-tarpon-springs-pool-co", is_fixture: true },
    ]);
    expect(split.unmatched.map((r) => r.company_id)).toEqual(["c"]);
    expect(split.real.map((r) => r.company_id)).toEqual(["a"]);
  });

  it("claims nothing is real when the fixtures call returned nothing", () => {
    // A failed call must read as "split unavailable", never as "no fixtures".
    const split = splitByFixture(rows, []);
    expect(split.real).toEqual([]);
    expect(split.fixture).toEqual([]);
    expect(split.unmatched).toHaveLength(3);
  });
});

describe("presentation of the money", () => {
  it("formats integer cents without ever having done float arithmetic", () => {
    expect(formatCents(74800)).toBe("$748.00");
    expect(formatCents(897600)).toBe("$8,976.00");
    expect(formatCents(0)).toBe("$0.00");
  });

  it("keeps the list-price caveat attached to the numbers", () => {
    expect(REVENUE_NOT_PLUMBED).toMatch(/list price/i);
    expect(REVENUE_NOT_PLUMBED).toMatch(/not necessarily what Stripe charged/i);
  });
});
