import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import { AlertTriangle, Building2, RefreshCw, Search, ShieldCheck } from "lucide-react";
import MobileHeader from "@/components/MobileHeader";
import PlatformMetricsSummary from "@/components/platform/PlatformMetricsSummary";
import PlatformRevenuePanel, {
  type AtRiskRow,
  type AtRiskState,
  type ChurnRow,
  type DataQualityRow,
  type LeavingRow,
} from "@/components/platform/PlatformRevenuePanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { isOverPoolLimit, plans, TRIAL_DAYS } from "@/marketing/plans";
import {
  attentionOf,
  fetchPlatformFixtures,
  fetchPlatformOverview,
  formatCents,
  LIFECYCLE_LABELS,
  PlatformForbiddenError,
  planMonthlyCents,
  REVENUE_NOT_PLUMBED,
  rollUp,
  rollUpRevenue,
  sortByAttention,
  splitByFixture,
  type AttentionTone,
  type LifecycleState,
  type PlatformCompany,
} from "@/lib/platform-console";

/**
 * The platform console.
 *
 * This is not another tenant screen. Every other page in the app answers "what
 * does THIS pool company know about ITS customers"; this one answers "which
 * pool companies are on OnePolerApp, and which of them are paying us". It is
 * reached only by a member of the `platform_admins` allow-list, and it reads
 * only through the `platform-console` edge function — never `companies`
 * directly, which would work today for an owner and become a cross-tenant hole
 * the moment there is a second paying tenant.
 *
 * This file owns ALL fetching and ALL derivation for the screen. The two
 * components below it (`PlatformMetricsSummary`, `PlatformRevenuePanel`) take
 * plain props and import nothing from the data layer, which is what keeps the
 * "no client-side cross-tenant query" rule checkable by reading their imports.
 *
 * Every figure below names the column it comes from. Four things the data does
 * that this screen deliberately does not smooth over:
 *
 *   * PAYING can legitimately be zero. A revenue screen showing 0 is correct
 *     and useful; one that finds something friendlier to show instead is not.
 *   * `status = 'active'` is not proof of payment. A tenant can read active
 *     with no Stripe subscription behind it because the status was set by
 *     hand. That is surfaced as its own state, with its own count, on the
 *     first screenful — not folded into paying and not quietly dropped.
 *   * MONEY IS LIST PRICE. `companies` stores a plan, an interval and a
 *     subscription id — no amount, no currency. See REVENUE_NOT_PLUMBED, which
 *     is rendered next to the figures rather than left in a comment.
 *   * A SEEDED TENANT IS NOT A CUSTOMER. The fixture split comes from a second
 *     gated call. If it fails, the screen says the split is unavailable; it
 *     never assumes "no fixtures", which would promote seeded revenue to fact.
 */

const TONE_BADGE: Record<AttentionTone, "destructive" | "warning" | "outline" | "success"> = {
  critical: "destructive",
  warning: "warning",
  neutral: "outline",
  good: "success",
};

const STATE_BADGE: Record<LifecycleState, "destructive" | "warning" | "outline" | "success" | "info"> = {
  paying: "success",
  active_without_subscription: "warning",
  trialing: "info",
  trial_expired: "destructive",
  past_due: "destructive",
  suspended: "destructive",
  canceled: "outline",
  unknown: "destructive",
};

const DAY_MS = 24 * 60 * 60 * 1000;

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return format(new Date(t), "d MMM yyyy");
}

function fmtAgo(iso: string | null): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "never";
  return `${formatDistanceToNowStrict(new Date(t))} ago`;
}

function s(n: number): string {
  return n === 1 ? "" : "s";
}

/**
 * The plan's display name, or the raw id when the price table does not know it.
 *
 * Deliberately NOT `getPlan()`, which falls back to the Free plan for an
 * unrecognised id. A tenant on an unknown plan must read as unknown, not as
 * free — the same reason `planMonthlyCents` returns null rather than 0.
 */
function planLabelOf(row: PlatformCompany): string {
  const plan = plans.find((p) => p.id === row.plan);
  return `${plan ? plan.name : row.plan} / ${row.plan_interval}`;
}

/** floor((now - current_period_end) / day), or null when it has not elapsed. */
function daysUnpaidOf(row: PlatformCompany, now: Date): number | null {
  if (!row.current_period_end) return null;
  const end = Date.parse(row.current_period_end);
  if (Number.isNaN(end)) return null;
  const elapsed = Math.floor((now.getTime() - end) / DAY_MS);
  return elapsed > 0 ? elapsed : null;
}

/** What this tenant pays us per month, for the roster's "Pays" column. */
function paysLabel(row: PlatformCompany): string {
  if (row.lifecycle_state !== "paying") return "—";
  const cents = planMonthlyCents(row.plan, row.plan_interval);
  return cents === null ? "Not priced" : formatCents(cents);
}

/**
 * How much trial is left. A negative `trial_days_remaining` means one thing
 * only — the trial lapsed and nothing moved the row out of `trialing` — so it
 * reads as lapsed rather than as a minus sign.
 */
function trialLeftLabel(row: PlatformCompany): string {
  const d = row.trial_days_remaining;
  if (d === null) return "—";
  if (d < 0) return `Lapsed ${Math.abs(d)} day${s(Math.abs(d))} ago`;
  if (row.lifecycle_state !== "trialing") return "—";
  if (d === 0) return "Ends today";
  return `${d} day${s(d)}`;
}

const STATE_FILTERS: Array<{ key: LifecycleState | "all"; label: string }> = [
  { key: "all", label: "All" },
  { key: "paying", label: "Paying" },
  { key: "trialing", label: "Trialing" },
  { key: "trial_expired", label: "Trial expired" },
  { key: "active_without_subscription", label: "Active, no subscription" },
  { key: "past_due", label: "Past due" },
  { key: "suspended", label: "Suspended" },
  { key: "canceled", label: "Canceled" },
  { key: "unknown", label: "Unknown" },
];

export default function PlatformConsole() {
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState<LifecycleState | "all">("all");

  const { data, isPending, isFetching, error, refetch } = useQuery({
    queryKey: ["platform-overview"],
    queryFn: fetchPlatformOverview,
    staleTime: 60 * 1000,
    retry: false,
  });

  // The fixture flags ride on their own call because widening the roster's
  // RETURN TABLE would mean dropping and recreating it. A failure here is NOT
  // fatal to the screen — it degrades one caveat, and the caveat says so.
  const {
    data: fixtureData,
    error: fixtureError,
    isPending: fixturesPending,
  } = useQuery({
    queryKey: ["platform-fixtures"],
    queryFn: fetchPlatformFixtures,
    staleTime: 60 * 1000,
    retry: false,
  });

  const rows = useMemo<PlatformCompany[]>(() => data?.companies ?? [], [data]);
  const totals = useMemo(() => rollUp(rows), [rows]);
  const revenue = useMemo(() => rollUpRevenue(rows), [rows]);

  /**
   * Real customers vs seeded fixtures.
   *
   * The split counts as AVAILABLE only when the call succeeded AND every roster
   * row was accounted for. A row the fixtures call did not return lands in
   * `unmatched`, and a tenant we cannot vouch for must not be silently promoted
   * into "real" — that is exactly how a headline of pure fiction gets presented
   * as revenue.
   */
  const fixtures = useMemo(() => {
    const flags = fixtureData?.companies ?? [];
    const { real, fixture, unmatched } = splitByFixture(rows, flags);
    const available =
      !fixtureError && !fixturesPending && fixtureData !== undefined && unmatched.length === 0;
    return {
      available,
      realTenantCount: real.length,
      fixtureTenantCount: fixture.length,
      realMrrCents: rollUpRevenue(real).mrrCents,
      fixtureMrrCents: rollUpRevenue(fixture).mrrCents,
    };
  }, [rows, fixtureData, fixtureError, fixturesPending]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (stateFilter !== "all" && r.lifecycle_state !== stateFilter) return false;
      if (needle && !r.company_name.toLowerCase().includes(needle)) return false;
      return true;
    });
    return sortByAttention(filtered);
  }, [rows, search, stateFilter]);

  const discrepancies = useMemo(
    () => rows.filter((r) => r.lifecycle_state === "active_without_subscription"),
    [rows],
  );

  /** Which tenant is which in the fixtures payload, for the roster's Source column. */
  const fixtureById = useMemo(
    () => new Map((fixtureData?.companies ?? []).map((f) => [f.company_id, f.is_fixture])),
    [fixtureData],
  );

  // ── the money detail, all folded here so the panel stays presentational ────
  const panel = useMemo(() => {
    const now = new Date();
    const centsOrNull = (r: PlatformCompany) => planMonthlyCents(r.plan, r.plan_interval);

    const atRisk: AtRiskRow[] = rows
      .filter((r) => r.lifecycle_state === "past_due" || r.lifecycle_state === "suspended")
      .map((r) => ({
        companyId: r.company_id,
        companyName: r.company_name,
        planLabel: planLabelOf(r),
        state: r.lifecycle_state as AtRiskState,
        monthlyCents: centsOrNull(r),
        daysUnpaid: daysUnpaidOf(r, now),
      }));

    const cutoff30 = now.getTime() - 30 * DAY_MS;
    const churn30d: ChurnRow[] = rows
      .filter((r) => r.canceled_at !== null && Date.parse(r.canceled_at) >= cutoff30)
      .sort((a, b) => Date.parse(b.canceled_at!) - Date.parse(a.canceled_at!))
      .map((r) => ({
        companyId: r.company_id,
        companyName: r.company_name,
        planLabel: planLabelOf(r),
        canceledAt: r.canceled_at!,
        monthlyCents: centsOrNull(r),
      }));

    // Cancellation booked while the tenant is still billable. Distinct from a
    // tenant that has already gone: that one is `canceled` and is counted above.
    const leavingAtPeriodEnd: LeavingRow[] = rows
      .filter((r) => r.cancel_scheduled && r.lifecycle_state !== "canceled")
      .map((r) => ({
        companyId: r.company_id,
        companyName: r.company_name,
        leavesAt: r.current_period_end,
        monthlyCents: centsOrNull(r),
      }));

    // Each of these is a decision for the owner, not a rendering bug. The
    // unpaid-days fact is deliberately NOT repeated here — the at-risk table
    // states it once, and the same fact seen twice reads as two problems.
    const checks: Array<Omit<DataQualityRow, "companyNames"> & { of: PlatformCompany[] }> = [
      {
        id: "free-plan-trialing",
        label: "On the free plan but marked as trialing",
        detail:
          "companies.plan is 'free' while companies.status is 'trialing'. A free plan has nothing to trial, so the trial clock on these rows will expire against a plan that costs nothing.",
        tone: "warning",
        of: rows.filter((r) => r.plan === "free" && r.status === "trialing"),
      },
      {
        id: "trial-lapsed-still-trialing",
        label: "Trial has lapsed but the status still reads trialing",
        detail:
          "trial_ends_at is in the past while companies.status is still 'trialing'. Nothing moved these rows on when the clock ran out, so they still hold app access.",
        tone: "critical",
        of: rows.filter((r) => r.lifecycle_state === "trial_expired"),
      },
      {
        id: "unpriced-plan",
        label: "On a plan the price table does not contain",
        detail:
          "companies.plan is not an id in the plan table, so no price exists for it. These tenants are excluded from every money figure on this screen rather than valued at $0.",
        tone: "critical",
        of: rows.filter((r) => centsOrNull(r) === null),
      },
      {
        id: "over-pool-limit",
        label: "Over the pool cap for the plan they are on",
        detail:
          "active_pool_count exceeds the plan's poolLimit in the plan table. They are using more than the tier allows, which is either an upsell or an enforcement gap.",
        tone: "warning",
        of: rows.filter((r) => isOverPoolLimit(r.plan, r.active_pool_count)),
      },
      {
        id: "nonstandard-trial-length",
        label: `Trial length is not the standard ${TRIAL_DAYS} days`,
        detail: `trial_ends_at minus created_at is not ${TRIAL_DAYS} days. Either the row was set up by hand or the trial was extended; neither is visible anywhere else.`,
        tone: "neutral",
        of: rows.filter((r) => {
          if (!r.trial_ends_at) return false;
          const ends = Date.parse(r.trial_ends_at);
          const started = Date.parse(r.signed_up_at);
          if (Number.isNaN(ends) || Number.isNaN(started)) return false;
          return Math.round((ends - started) / DAY_MS) !== TRIAL_DAYS;
        }),
      },
      {
        id: "no-activity-signal",
        label: "No activity has ever been recorded",
        detail:
          "activity_log holds no row for these tenants, so last_activity_at is null. That is a gap in what we log, not proof the tenant is idle — they read as 'No signal' in the roster, and 'Quiet for N days' is reserved for a tenant whose recorded activity actually stopped.",
        tone: "neutral",
        of: rows.filter((r) => r.last_activity_at === null && r.active_user_count > 0),
      },
    ];

    const dataQuality: DataQualityRow[] = checks
      .filter((c) => c.of.length > 0)
      .map(({ of, ...rest }) => ({ ...rest, companyNames: of.map((r) => r.company_name) }));

    return { atRisk, churn30d, leavingAtPeriodEnd, dataQuality };
  }, [rows]);

  if (error) {
    const forbidden = error instanceof PlatformForbiddenError;
    return (
      <div className="p-6 max-w-lg mx-auto text-center flex flex-col items-center gap-3">
        <ShieldCheck className="h-8 w-8 text-muted-foreground" />
        <h1 className="font-display text-lg font-bold text-heading">
          {forbidden ? "Not available for this account" : "Could not load the platform console"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {forbidden
            ? "This console is limited to operators of the OnePolerApp platform. Being the owner of a company account does not grant access."
            : "The platform console could not be reached. Nothing has changed; try again."}
        </p>
        {!forbidden && (
          <Button onClick={() => refetch()} variant="outline" size="sm">
            Try again
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      <MobileHeader title="Platform" subtitle="OnePolerApp subscribers" />
      <div className="px-4 md:px-6 py-4 md:py-6 pt-[calc(env(safe-area-inset-top)+3rem)] md:pt-6 space-y-5 max-w-[1400px] mx-auto">
        {/* Header — says plainly whose money this is, because the same person
            also owns an ordinary tenant and could otherwise read these numbers
            as their own company's. */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="hidden md:block font-display text-2xl font-bold text-heading">
              Platform console
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              Pool companies subscribed to OnePolerApp — our revenue, not theirs.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {data?.generatedAt && (
              <span className="text-[11px] text-muted-foreground hidden sm:inline">
                As of {fmtAgo(data.generatedAt)}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isFetching}
              aria-label="Refresh platform figures"
            >
              <RefreshCw className={cn("h-4 w-4 mr-1.5", isFetching && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>

        {isPending ? (
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-28 rounded-xl border border-border bg-muted/40 animate-pulse" />
            ))}
          </div>
        ) : (
          <>
            <PlatformMetricsSummary
              payingCount={revenue.payingCount}
              mrrCents={revenue.mrrCents}
              arrCents={revenue.arrCents}
              arpaCents={revenue.arpaCents}
              signUpsTotal={totals.signUpsTotal}
              signUpsLast30Days={totals.signUpsLast30Days}
              trialsActive={totals.trialsActive}
              trialsEndingWithin7Days={totals.trialsEndingWithin7Days}
              trialPipelineCents={revenue.trialPipelineCents}
              trialsExpiredUnconverted={totals.trialsExpiredUnconverted}
              trialsLostCents={revenue.trialsLostCents}
              atRiskCount={revenue.atRiskCount}
              atRiskCents={revenue.atRiskCents}
              activeWithoutSubscription={totals.activeWithoutSubscription}
              activeWithoutSubscriptionCents={revenue.activeWithoutSubscriptionCents}
              pastDue={totals.pastDue}
              canceled={totals.canceled}
              poolsUnderManagement={totals.poolsUnderManagement}
              seatsInUse={totals.seatsInUse}
              unpricedPlanCount={revenue.unpricedPlanCount}
              fixtureSplitAvailable={fixtures.available}
              realMrrCents={fixtures.realMrrCents}
              fixtureTenantCount={fixtures.fixtureTenantCount}
              realTenantCount={fixtures.realTenantCount}
            />

            {/* The discrepancy, named and listed. It is real data about the
                owner's own platform and they should meet it on day one. */}
            {discrepancies.length > 0 && (
              <div className="rounded-xl border border-warning-surface bg-warning-surface/40 p-4 flex gap-3">
                <AlertTriangle className="h-5 w-5 text-warning-on-surface shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-heading">
                    {discrepancies.length === 1
                      ? "1 company reads as active with no subscription behind it"
                      : `${discrepancies.length} companies read as active with no subscription behind them`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Their <code className="font-mono">companies.status</code> is{" "}
                    <code className="font-mono">active</code> but{" "}
                    <code className="font-mono">stripe_subscription_id</code> is empty, so no Stripe
                    subscription is billing them. They are excluded from Paying above — counting them
                    would report revenue that does not exist. Either the status was set by hand, or a
                    subscription was created and never written back.
                  </p>
                  <p className="text-xs font-medium text-foreground pt-0.5">
                    {discrepancies.map((d) => d.company_name).join(", ")}
                  </p>
                </div>
              </div>
            )}

            {/* The money detail. The list-price caveat travels WITH the figures
                rather than sitting in a comment or a separate info box. */}
            <PlatformRevenuePanel
              mrrCents={revenue.mrrCents}
              arrCents={revenue.arrCents}
              arpaCents={revenue.arpaCents}
              payingCount={revenue.payingCount}
              planMix={revenue.planMix}
              atRisk={panel.atRisk}
              atRiskCents={revenue.atRiskCents}
              churn30d={panel.churn30d}
              churn90dCount={revenue.churn90dCount}
              churnedMrr30dCents={revenue.churnedMrr30dCents}
              leavingAtPeriodEnd={panel.leavingAtPeriodEnd}
              dataQuality={panel.dataQuality}
              fixtureSplitAvailable={fixtures.available}
              fixtureTenantCount={fixtures.fixtureTenantCount}
              realTenantCount={fixtures.realTenantCount}
              fixtureMrrCents={fixtures.fixtureMrrCents}
              realMrrCents={fixtures.realMrrCents}
              caveat={REVENUE_NOT_PLUMBED}
            />

            {/* The roster. Ordered by what needs attention, never alphabetically. */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Find a company"
                    className="pl-9"
                    aria-label="Find a company"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {STATE_FILTERS.map((f) => (
                    <button
                      key={f.key}
                      onClick={() => setStateFilter(f.key)}
                      className={cn(
                        "rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                        stateFilter === f.key
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground hover:bg-muted",
                      )}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {rows.length === 0 ? (
                <div className="rounded-xl border border-border bg-card p-10 text-center">
                  <Building2 className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                  <p className="text-sm font-semibold text-heading">No pool company has signed up yet</p>
                  <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
                    Every number above is zero because <code className="font-mono">companies</code> is
                    empty, not because anything failed. The first sign-up will appear here.
                  </p>
                </div>
              ) : visible.length === 0 ? (
                <div className="rounded-xl border border-border bg-card p-10 text-center">
                  <p className="text-sm font-semibold text-heading">Nothing matches that filter</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {rows.length} {rows.length === 1 ? "company is" : "companies are"} on the platform.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-border bg-card overflow-x-auto">
                  <table
                    className="w-full text-sm min-w-[1180px]"
                    aria-label="Pool companies on OnePolerApp"
                  >
                    <thead>
                      <tr className="border-b border-border text-left">
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Company</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">State</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Needs attention</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Plan</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Signed up</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide text-right">Users</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide text-right">Clients</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide text-right">Pools</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Last activity</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide text-right">Pays</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Trial left</th>
                        <th className="px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((row) => {
                        const attention = attentionOf(row);
                        const plan = plans.find((p) => p.id === row.plan);
                        const isFixture = fixtureById.get(row.company_id);
                        return (
                          <tr key={row.company_id} className="border-b border-border last:border-0 hover:bg-muted/40">
                            <td className="px-4 py-2.5 font-semibold text-heading whitespace-nowrap">
                              {row.company_name}
                            </td>
                            <td className="px-4 py-2.5">
                              <Badge variant={STATE_BADGE[row.lifecycle_state]}>
                                {LIFECYCLE_LABELS[row.lifecycle_state] ?? row.status}
                              </Badge>
                            </td>
                            <td className="px-4 py-2.5">
                              <Badge variant={TONE_BADGE[attention.tone]}>{attention.reason}</Badge>
                            </td>
                            {/* An unknown plan id reads as unknown. It never
                                falls back to "Free", which would price a real
                                tenant at nothing. */}
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                              {plan ? (
                                <>
                                  {plan.name}
                                  <span className="text-xs"> / {row.plan_interval}</span>
                                </>
                              ) : (
                                <>
                                  <span className="font-mono">{row.plan}</span>
                                  <Badge variant="warning" className="ml-2 align-middle">
                                    Not in plan table
                                  </Badge>
                                </>
                              )}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                              {fmtDate(row.signed_up_at)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                              {row.active_user_count}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                              {row.active_customer_count.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                              {row.active_pool_count.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                              {fmtAgo(row.last_activity_at)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap text-muted-foreground">
                              {paysLabel(row)}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                              {trialLeftLabel(row)}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                              {isFixture === undefined ? "—" : isFixture ? "Fixture" : "Live"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <p className="text-[11px] text-muted-foreground">
                Sorted by what needs attention: lapsed trials first, then billing problems, then the
                active-with-no-subscription discrepancy, then trials about to end, then tenants we
                watched go quiet. Healthy paying accounts sort last, and so do the ones marked{" "}
                <span className="font-medium text-foreground">No signal</span> — those have staff but
                no <code className="font-mono">activity_log</code> row to judge them by, which is a
                gap in what we record rather than a tenant that stopped.
              </p>
            </div>
          </>
        )}
      </div>
    </>
  );
}
