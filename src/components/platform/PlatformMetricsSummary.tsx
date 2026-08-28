import {
  AlertTriangle,
  Building2,
  CircleDollarSign,
  CreditCard,
  Hourglass,
  Info,
  TrendingDown,
  Users,
  Waves,
} from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The KPI band at the top of the platform console.
 *
 * Purely presentational: every figure arrives as a prop, already folded by the
 * parent. This file does no fetching, holds no query, and imports nothing from
 * `@/lib/platform-console` or `@/marketing/plans` — which is what lets it be
 * built and reviewed on its own.
 *
 * Three rules it exists to enforce, all of them about not flattering the data:
 *
 *   * MONEY IS LIST PRICE, AND SAYS SO. `companies` stores a plan, an interval
 *     and a subscription id — no amount and no currency. Every dollar here is
 *     what the plan costs, not what Stripe charged. The MRR tile names the gap
 *     that follows from that — a coupon, a proration or a grandfathered rate is
 *     invisible to us — in its own secondary line, next to the number, not in a
 *     tooltip and not in this comment.
 *   * A SEEDED TENANT IS NOT A CUSTOMER. When the fixture split is available,
 *     the money tiles print the non-fixture figure beside the total. When it is
 *     NOT available the tiles say so — they never assume zero fixtures, which
 *     would silently promote seeded revenue to real revenue.
 *   * WHAT CANNOT BE MEASURED IS NAMED, NOT APPROXIMATED. Conversion rate,
 *     churn rate, NRR, LTV and CAC all need a population at a point in the
 *     past, and nothing in this system records a lifecycle event. They appear
 *     as an explicit "not tracked" line — never as a zero or a dash sitting in
 *     a tile, where they would be indistinguishable from a real measurement.
 */

/** Display only. Money is integer cents everywhere else; this is the last step. */
function usd(cents: number): string {
  if (!Number.isFinite(cents)) return "—";
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** A headline number, with the column it is derived from spelled out beneath it. */
function Tile({
  label,
  value,
  detail,
  source,
  icon: Icon,
  tone = "neutral",
}: {
  label: string;
  value: number | string;
  detail?: string;
  source: string;
  icon: React.ElementType;
  tone?: "neutral" | "good" | "warning" | "critical";
}) {
  const toneRing =
    tone === "critical"
      ? "border-destructive/30 bg-destructive/[0.04]"
      : tone === "warning"
        ? "border-warning-surface bg-warning-surface/40"
        : tone === "good"
          ? "border-success-surface bg-success-surface/40"
          : "border-border bg-card";

  return (
    <div className={cn("rounded-xl border p-4 flex flex-col gap-1 min-w-0", toneRing)}>
      <div className="flex items-center gap-2 text-muted-foreground">
        <Icon className="h-4 w-4 shrink-0" strokeWidth={2} />
        <span className="text-[11px] font-semibold uppercase tracking-wide truncate">{label}</span>
      </div>
      <div className="font-display text-3xl font-bold text-heading leading-none">{value}</div>
      {detail && <div className="text-xs font-medium text-foreground">{detail}</div>}
      <div className="text-[11px] text-muted-foreground leading-snug mt-auto pt-1">{source}</div>
    </div>
  );
}

/** A secondary figure for the strip below the tiles. Deliberately not a Tile. */
function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex items-baseline gap-2 min-w-0">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground shrink-0">
        {label}
      </span>
      <span className="font-display text-base font-bold text-heading tabular-nums">{value}</span>
      <span className="text-[11px] text-muted-foreground truncate">{note}</span>
    </div>
  );
}

export interface PlatformMetricsSummaryProps {
  /** lifecycle_state === 'paying'. */
  payingCount: number;
  /** Integer cents. List price. */
  mrrCents: number;
  arrCents: number;
  /** null when payingCount === 0 — render an em dash, never $0.00. */
  arpaCents: number | null;

  signUpsTotal: number;
  signUpsLast30Days: number;

  trialsActive: number;
  trialsEndingWithin7Days: number;
  /** Integer cents of live-trial pipeline at list price. */
  trialPipelineCents: number;

  trialsExpiredUnconverted: number;
  trialsLostCents: number;

  /** past_due + suspended. */
  atRiskCount: number;
  atRiskCents: number;

  activeWithoutSubscription: number;
  /** Dollars deliberately EXCLUDED from mrrCents. */
  activeWithoutSubscriptionCents: number;

  pastDue: number;
  canceled: number;

  poolsUnderManagement: number;
  seatsInUse: number;

  /** companies.plan values absent from the plan table. > 0 must be stated on the MRR tile. */
  unpricedPlanCount: number;

  /** False when the fixtures call failed. NEVER default to true. */
  fixtureSplitAvailable: boolean;
  /** Meaningful only when fixtureSplitAvailable. */
  realMrrCents: number;
  fixtureTenantCount: number;
  realTenantCount: number;
}

export function PlatformMetricsSummary({
  payingCount,
  mrrCents,
  arrCents,
  arpaCents,
  signUpsTotal,
  signUpsLast30Days,
  trialsActive,
  trialsEndingWithin7Days,
  trialPipelineCents,
  trialsExpiredUnconverted,
  trialsLostCents,
  atRiskCount,
  atRiskCents,
  activeWithoutSubscription,
  activeWithoutSubscriptionCents,
  pastDue,
  canceled,
  poolsUnderManagement,
  seatsInUse,
  unpricedPlanCount,
  fixtureSplitAvailable,
  realMrrCents,
  fixtureTenantCount,
  realTenantCount,
}: PlatformMetricsSummaryProps) {
  // Sign-ups are a tenant count, so the seeded/live split belongs on it for the
  // same reason it belongs on the money: 23 of 26 rows today are fixtures, and
  // a total that hides that reads as growth.
  const signUpDetail = fixtureSplitAvailable
    ? `${signUpsLast30Days} in the last 30 days · ${realTenantCount} live, ${fixtureTenantCount} seeded`
    : `${signUpsLast30Days} in the last 30 days · live/seeded split unknown`;

  const trialDetail = `${
    trialsEndingWithin7Days > 0
      ? `${trialsEndingWithin7Days} ending within 7 days`
      : "None ending within 7 days"
  } · ${usd(trialPipelineCents)}/mo at list price`;

  // The fixture caveat is the whole credibility of this tile. When the split
  // could not be loaded we say that, rather than printing a total that looks
  // audited.
  const mrrDetailParts = [
    fixtureSplitAvailable
      ? `${usd(realMrrCents)} from non-fixture tenants`
      : "Fixture split unavailable — this total may include seeded tenants",
  ];
  if (unpricedPlanCount > 0) {
    mrrDetailParts.push(
      `${unpricedPlanCount} ${plural(unpricedPlanCount, "tenant", "tenants")} on an unrecognised plan, excluded`,
    );
  }

  // Green only when there is real, non-seeded money behind the number.
  const mrrTone: "neutral" | "good" | "warning" =
    !fixtureSplitAvailable || unpricedPlanCount > 0
      ? "warning"
      : realMrrCents > 0
        ? "good"
        : "neutral";

  return (
    <>
      {/* The three the owner named, then the one that actually costs money. */}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Tile
          label="Sign-ups"
          value={signUpsTotal}
          detail={signUpDetail}
          source="Rows in companies, by created_at"
          icon={Building2}
        />
        <Tile
          label="Trials"
          value={trialsActive}
          detail={trialDetail}
          source="status = trialing and trial_ends_at in the future"
          icon={Hourglass}
          tone={trialsEndingWithin7Days > 0 ? "warning" : "neutral"}
        />
        <Tile
          label="Paying"
          value={payingCount}
          detail={
            payingCount === 0
              ? "No company is paying us yet"
              : `${pastDue} past due · ${canceled} canceled`
          }
          source="status = active AND a real stripe_subscription_id — status alone is not proof"
          icon={CreditCard}
          tone={payingCount > 0 ? "good" : "neutral"}
        />
        {/* The divergence is named ON the tile, not in a tooltip or a comment.
            An operator who reads this number and then opens Stripe must already
            know why the two can disagree, in one line, before they do it. */}
        <Tile
          label="MRR (list price)"
          value={usd(mrrCents)}
          detail={mrrDetailParts.join(" · ")}
          source="Plan-table list price × paying tenants. A coupon, proration or grandfathered rate is invisible to us, so this can differ from Stripe."
          icon={CircleDollarSign}
          tone={mrrTone}
        />
      </div>

      {/* Secondary counts. Grounded the same way; just less urgent. */}
      <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
        <Tile
          label="Revenue at risk"
          value={usd(atRiskCents)}
          detail={
            atRiskCount === 0
              ? "No tenant is past due or suspended"
              : `${atRiskCount} ${plural(atRiskCount, "tenant", "tenants")} past due or suspended, per month`
          }
          source="status = past_due or suspended, at list price"
          icon={AlertTriangle}
          tone={atRiskCount > 0 ? "critical" : "neutral"}
        />
        <Tile
          label="Trials lost"
          value={trialsExpiredUnconverted}
          detail={
            trialsExpiredUnconverted === 0
              ? "No trial has lapsed"
              : `${usd(trialsLostCents)}/mo ended without converting`
          }
          source="status = trialing with trial_ends_at already past"
          icon={TrendingDown}
          tone={trialsExpiredUnconverted > 0 ? "critical" : "neutral"}
        />
        <Tile
          label="Active, no sub"
          value={activeWithoutSubscription}
          detail={
            activeWithoutSubscription === 0
              ? "No tenant reads active without a subscription"
              : `${usd(activeWithoutSubscriptionCents)}/mo not counted in MRR`
          }
          source="status = active with stripe_subscription_id null"
          icon={CreditCard}
          tone={activeWithoutSubscription > 0 ? "warning" : "neutral"}
        />
        <Tile
          label="Pools managed"
          value={poolsUnderManagement.toLocaleString()}
          source="Active bodies_of_water on active properties, all tenants"
          icon={Waves}
        />
        <Tile
          label="Seats in use"
          value={seatsInUse.toLocaleString()}
          source="profiles where active is not false, all tenants"
          icon={Users}
        />
      </div>

      {/* The two figures that are derived rather than counted, and then the
          honest list of what this console cannot measure at all. */}
      <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5">
          <Figure label="ARR (list price)" value={usd(arrCents)} note="MRR × 12, nothing else" />
          <Figure
            label="ARPA"
            value={arpaCents === null ? "—" : usd(arpaCents)}
            note={arpaCents === null ? "no paying tenants" : "per paying tenant, per month"}
          />
        </div>
        <div className="flex gap-2 items-start border-t border-border pt-2">
          <Info className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
          <p className="text-[11px] text-muted-foreground leading-snug">
            <span className="font-semibold text-foreground">Not tracked:</span> trial-to-paid
            conversion rate, churn rate, net revenue retention, expansion and contraction MRR, LTV,
            CAC and payback. Every one of them needs the paying population at a point in the past,
            and nothing in this system records a lifecycle event — <code className="font-mono">companies</code>{" "}
            holds current state only. They are missing here rather than estimated, because an
            estimate would be indistinguishable from a measurement.
          </p>
        </div>
      </div>
    </>
  );
}

export default PlatformMetricsSummary;
