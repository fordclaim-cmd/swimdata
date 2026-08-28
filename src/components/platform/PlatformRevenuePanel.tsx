import { format } from "date-fns";
import { AlertTriangle, CalendarClock, ClipboardList, Info, Layers, TrendingDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * The money detail behind the platform KPI band.
 *
 * Purely presentational: every figure arrives as an integer number of cents and
 * is divided by 100 exactly once, at the moment it is printed. Nothing here
 * fetches, and nothing here decides what counts as revenue — that ruling lives
 * in SQL (`public.platform_company_roster`) and in the fold over its rows.
 *
 * Three things this panel refuses to do, because doing them is how a revenue
 * screen starts lying:
 *
 *   * It never prints a churn RATE. A rate needs the paying population at the
 *     START of the window, and `companies` stores current state only. The count
 *     and the dollars attached to it are fully observable; the rate is not, so
 *     it is named as unavailable rather than approximated.
 *   * A plan the price table does not recognise renders "Not priced" and is
 *     excluded from the percentage base. It is never valued at $0 — a silent
 *     zero is indistinguishable from a real one.
 *   * When the fixture split is unavailable it says so. It never assumes zero
 *     fixtures, which would quietly promote seeded revenue to fact.
 */

export type AtRiskState = "past_due" | "suspended";

export interface PlanMixRow {
  planId: string;
  planLabel: string;
  monthlyCount: number;
  yearlyCount: number;
  payingCount: number;
  /** Integer cents contributed to MRR by this plan's PAYING tenants. 0 when !priced. */
  mrrCents: number;
  /** False when planId is not in the plan table — render 'Not priced', never $0. */
  priced: boolean;
}

export interface AtRiskRow {
  companyId: string;
  companyName: string;
  planLabel: string;
  state: AtRiskState;
  /** null when the plan is unpriced. */
  monthlyCents: number | null;
  /** floor((now - current_period_end)/day); null when not elapsed or unknown. */
  daysUnpaid: number | null;
}

export interface ChurnRow {
  companyId: string;
  companyName: string;
  planLabel: string;
  /** ISO. companies.canceled_at. */
  canceledAt: string;
  monthlyCents: number | null;
}

export interface LeavingRow {
  companyId: string;
  companyName: string;
  /** ISO. companies.current_period_end. */
  leavesAt: string | null;
  monthlyCents: number | null;
}

export interface DataQualityRow {
  id: string;
  label: string;
  detail: string;
  companyNames: string[];
  tone: "critical" | "warning" | "neutral";
}

export interface PlatformRevenuePanelProps {
  mrrCents: number;
  arrCents: number;
  arpaCents: number | null;
  payingCount: number;

  planMix: PlanMixRow[];

  atRisk: AtRiskRow[];
  atRiskCents: number;

  churn30d: ChurnRow[];
  churn90dCount: number;
  churnedMrr30dCents: number;
  leavingAtPeriodEnd: LeavingRow[];

  dataQuality: DataQualityRow[];

  /** False when the fixtures call failed — say so, do not assume zero fixtures. */
  fixtureSplitAvailable: boolean;
  fixtureTenantCount: number;
  realTenantCount: number;
  fixtureMrrCents: number;
  realMrrCents: number;

  /** The rewritten REVENUE_NOT_PLUMBED list-price caveat, passed in as a string. */
  caveat: string;
}

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Integer cents in, display string out. The only division in this file. */
function money(cents: number): string {
  return USD.format(cents / 100);
}

/** An unpriced plan reads as unpriced. It never reads as free. */
function moneyOrUnpriced(cents: number | null): string {
  return cents === null ? "Not priced" : money(cents);
}

function plural(n: number): string {
  return n === 1 ? "" : "s";
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return format(new Date(t), "d MMM yyyy");
}

const DQ_BADGE: Record<DataQualityRow["tone"], "destructive" | "warning" | "outline"> = {
  critical: "destructive",
  warning: "warning",
  neutral: "outline",
};

const AT_RISK_LABEL: Record<AtRiskState, string> = {
  past_due: "Past due",
  suspended: "Suspended",
};

const TH = "px-4 py-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide";
const TD = "px-4 py-2.5 text-muted-foreground whitespace-nowrap";

/** A section heading with its own one-line explanation of where the numbers come from. */
function SectionHeader({
  icon: Icon,
  title,
  source,
  aside,
}: {
  icon: React.ElementType;
  title: string;
  source: string;
  aside?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-heading">
          <Icon className="h-4 w-4 text-muted-foreground shrink-0" strokeWidth={2} />
          {title}
        </h3>
        <p className="text-[11px] text-muted-foreground mt-0.5">{source}</p>
      </div>
      {aside && <div className="shrink-0">{aside}</div>}
    </div>
  );
}

/** Empty is a result, not a blank space. */
function NoneLine({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** One of the three headline figures, with its fixture caveat sitting beside it. */
function Headline({
  label,
  value,
  detail,
  source,
}: {
  label: string;
  value: string;
  detail: string;
  source: string;
}) {
  return (
    <div className="p-4 min-w-0 flex flex-col gap-1">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <span className="font-display text-3xl font-bold text-heading leading-none tabular-nums">
        {value}
      </span>
      <span className="text-xs font-medium text-foreground">{detail}</span>
      <span className="text-[11px] text-muted-foreground leading-snug mt-auto pt-1">{source}</span>
    </div>
  );
}

export function PlatformRevenuePanel({
  mrrCents,
  arrCents,
  arpaCents,
  payingCount,
  planMix,
  atRisk,
  atRiskCents,
  churn30d,
  churn90dCount,
  churnedMrr30dCents,
  leavingAtPeriodEnd,
  dataQuality,
  fixtureSplitAvailable,
  fixtureTenantCount,
  realTenantCount,
  fixtureMrrCents,
  realMrrCents,
  caveat,
}: PlatformRevenuePanelProps) {
  const tenantTotal = fixtureTenantCount + realTenantCount;

  // Every paying tenant is seeded. Said plainly, because the alternative is an
  // owner quoting $748 of fiction to someone who matters.
  const allRevenueIsFixture = fixtureSplitAvailable && realMrrCents === 0 && fixtureMrrCents > 0;

  const mrrDetail = fixtureSplitAvailable
    ? `${money(realMrrCents)} from non-fixture tenants`
    : "Fixture split unavailable — this total may include seeded tenants";
  const arrDetail = fixtureSplitAvailable
    ? `${money(realMrrCents * 12)} from non-fixture tenants`
    : "Fixture split unavailable — this total may include seeded tenants";

  // The percentage base excludes unpriced plans, so a plan we cannot price
  // cannot dilute the shares of the plans we can.
  const pricedBase = planMix.reduce((sum, r) => (r.priced ? sum + r.mrrCents : sum), 0);
  const unpricedRows = planMix.filter((r) => !r.priced);

  const shareOfMrr = (row: PlanMixRow): string => {
    if (!row.priced) return "—";
    if (pricedBase <= 0) return "—";
    return `${(Math.round((row.mrrCents * 1000) / pricedBase) / 10).toFixed(1)}%`;
  };

  const mixTotals = planMix.reduce(
    (acc, r) => ({
      monthly: acc.monthly + r.monthlyCount,
      yearly: acc.yearly + r.yearlyCount,
      paying: acc.paying + r.payingCount,
    }),
    { monthly: 0, yearly: 0, paying: 0 },
  );

  return (
    <section
      className="rounded-xl border border-border bg-card divide-y divide-border"
      aria-label="Platform revenue detail"
    >
      {/* 1 — HEADLINE. List price, and how much of it is real. */}
      <div className="p-4 space-y-3">
        <SectionHeader
          icon={Layers}
          title="Subscription revenue"
          source="companies.plan × companies.plan_interval, priced from the plan table, over paying tenants only"
          aside={
            fixtureSplitAvailable ? (
              <Badge variant={realTenantCount > 0 ? "info" : "warning"}>
                {fixtureTenantCount} of {tenantTotal} tenant{plural(tenantTotal)} seeded
              </Badge>
            ) : (
              <Badge variant="warning">Fixture split unavailable</Badge>
            )
          }
        />

        <div className="rounded-lg border border-border grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-border">
          <Headline
            label="MRR (list price)"
            value={money(mrrCents)}
            detail={mrrDetail}
            source="List price from the plan table × paying tenants — not the amount Stripe charged"
          />
          <Headline
            label="ARR (list price)"
            value={money(arrCents)}
            detail={arrDetail}
            source="MRR × 12. No trial, pipeline or booking value is annualised into it"
          />
          <Headline
            label="ARPA"
            value={arpaCents === null ? "—" : money(arpaCents)}
            detail={
              arpaCents === null
                ? "No paying tenants"
                : `Averaged across ${payingCount} paying tenant${plural(payingCount)}`
            }
            source={
              fixtureSplitAvailable
                ? "MRR ÷ paying tenants, fixtures included — a real-only average is not derivable"
                : "MRR ÷ paying tenants"
            }
          />
        </div>

        {allRevenueIsFixture && (
          <div className="rounded-lg border border-warning-surface bg-warning-surface/40 p-3 flex gap-2.5">
            <AlertTriangle className="h-4 w-4 text-warning-on-surface shrink-0 mt-0.5" />
            <p className="text-xs font-semibold text-heading">
              None of this is real revenue yet — every paying tenant is a seeded fixture.
            </p>
          </div>
        )}

        {!fixtureSplitAvailable && (
          <p className="text-xs text-muted-foreground">
            The fixture lookup did not return, so seeded tenants cannot be separated from live ones.
            These totals are shown unsplit rather than assumed to be all real.
          </p>
        )}

        <div className="rounded-lg border border-border bg-muted/30 p-3 flex gap-2.5">
          <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
          <p className="text-xs text-muted-foreground">{caveat}</p>
        </div>
      </div>

      {/* 2 — PLAN MIX. What people buy, weighted by what it is worth. */}
      <div className="p-4 space-y-3">
        <SectionHeader
          icon={Layers}
          title="Plan mix"
          source="Every tenant by companies.plan; the MRR column counts paying tenants only"
        />

        {planMix.length === 0 ? (
          <NoneLine>No tenant is on any plan yet.</NoneLine>
        ) : (
          <>
            <div className="rounded-lg border border-border overflow-x-auto">
              <table className="w-full text-sm min-w-[680px]">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th scope="col" className={TH}>Plan</th>
                    <th scope="col" className={cn(TH, "text-right")}>Tenants</th>
                    <th scope="col" className={cn(TH, "text-right")}>Monthly</th>
                    <th scope="col" className={cn(TH, "text-right")}>Yearly</th>
                    <th scope="col" className={cn(TH, "text-right")}>Paying</th>
                    <th scope="col" className={cn(TH, "text-right")}>MRR</th>
                    <th scope="col" className={cn(TH, "text-right")}>% of MRR</th>
                  </tr>
                </thead>
                <tbody>
                  {planMix.map((row) => (
                    <tr key={row.planId} className="border-b border-border last:border-0 hover:bg-muted/40">
                      <td className="px-4 py-2.5 font-semibold text-heading whitespace-nowrap">
                        {row.planLabel}
                        {!row.priced && (
                          <Badge variant="warning" className="ml-2 align-middle">
                            Not in plan table
                          </Badge>
                        )}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")}>
                        {row.monthlyCount + row.yearlyCount}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")}>{row.monthlyCount}</td>
                      <td className={cn(TD, "text-right tabular-nums")}>{row.yearlyCount}</td>
                      <td className={cn(TD, "text-right tabular-nums")}>{row.payingCount}</td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right tabular-nums whitespace-nowrap",
                          row.priced ? "font-semibold text-heading" : "text-muted-foreground italic",
                        )}
                      >
                        {row.priced ? money(row.mrrCents) : "Not priced"}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")}>{shareOfMrr(row)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-border bg-muted/30">
                    <td className="px-4 py-2.5 font-semibold text-heading whitespace-nowrap">Total</td>
                    <td className={cn(TD, "text-right tabular-nums font-semibold text-heading")}>
                      {mixTotals.monthly + mixTotals.yearly}
                    </td>
                    <td className={cn(TD, "text-right tabular-nums")}>{mixTotals.monthly}</td>
                    <td className={cn(TD, "text-right tabular-nums")}>{mixTotals.yearly}</td>
                    <td className={cn(TD, "text-right tabular-nums")}>{mixTotals.paying}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-heading whitespace-nowrap">
                      {money(pricedBase)}
                    </td>
                    <td className={cn(TD, "text-right tabular-nums")}>
                      {pricedBase > 0 ? "100.0%" : "—"}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {unpricedRows.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {unpricedRows.length} plan id{plural(unpricedRows.length)} (
                <span className="font-mono">{unpricedRows.map((r) => r.planId).join(", ")}</span>) are
                not in the plan table, so their tenants are excluded from MRR and from the percentage
                base. They are not priced at $0.
              </p>
            )}
          </>
        )}
      </div>

      {/* 3 — AT RISK. Churn that has not happened yet. */}
      <div className="p-4 space-y-3">
        <SectionHeader
          icon={AlertTriangle}
          title="Revenue at risk"
          source="companies.status of past_due or suspended, against companies.current_period_end"
          aside={
            atRisk.length > 0 ? (
              <Badge variant="destructive">
                {money(atRiskCents)}/mo across {atRisk.length} tenant{plural(atRisk.length)}
              </Badge>
            ) : undefined
          }
        />

        {atRisk.length === 0 ? (
          <NoneLine>No tenant is past due or suspended.</NoneLine>
        ) : (
          <div className="rounded-lg border border-border overflow-x-auto">
            <table className="w-full text-sm min-w-[620px]">
              <thead>
                <tr className="border-b border-border text-left">
                  <th scope="col" className={TH}>Company</th>
                  <th scope="col" className={TH}>State</th>
                  <th scope="col" className={TH}>Plan</th>
                  <th scope="col" className={cn(TH, "text-right")}>Monthly</th>
                  <th scope="col" className={TH}>Unpaid</th>
                </tr>
              </thead>
              <tbody>
                {atRisk.map((row) => (
                  <tr key={row.companyId} className="border-b border-border last:border-0 hover:bg-muted/40">
                    <td className="px-4 py-2.5 font-semibold text-heading whitespace-nowrap">
                      {row.companyName}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant="destructive">{AT_RISK_LABEL[row.state]}</Badge>
                    </td>
                    <td className={TD}>{row.planLabel}</td>
                    <td
                      className={cn(
                        "px-4 py-2.5 text-right tabular-nums whitespace-nowrap",
                        row.monthlyCents === null
                          ? "text-muted-foreground italic"
                          : "font-semibold text-heading",
                      )}
                    >
                      {moneyOrUnpriced(row.monthlyCents)}
                    </td>
                    {/* Said once, here. The data-quality strip does not repeat it. */}
                    <td className={TD}>
                      {row.daysUnpaid === null
                        ? "No elapsed period end on record"
                        : `Unpaid for ${row.daysUnpaid} day${plural(row.daysUnpaid)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4 — CHURN. A count and the dollars. Never a rate. */}
      <div className="p-4 space-y-3">
        <SectionHeader
          icon={TrendingDown}
          title="Cancellations"
          source="companies.canceled_at within the last 30 and 90 days"
        />

        {churn30d.length === 0 ? (
          <NoneLine>No cancellation in the last 30 days.</NoneLine>
        ) : (
          <>
            <p className="text-sm font-semibold text-heading">
              {churn30d.length} cancellation{plural(churn30d.length)} in the last 30 days,{" "}
              {money(churnedMrr30dCents)}/mo lost
            </p>
            <div className="rounded-lg border border-border overflow-x-auto">
              <table className="w-full text-sm min-w-[520px]">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th scope="col" className={TH}>Company</th>
                    <th scope="col" className={TH}>Plan</th>
                    <th scope="col" className={TH}>Canceled</th>
                    <th scope="col" className={cn(TH, "text-right")}>Monthly</th>
                  </tr>
                </thead>
                <tbody>
                  {churn30d.map((row) => (
                    <tr key={row.companyId} className="border-b border-border last:border-0 hover:bg-muted/40">
                      <td className="px-4 py-2.5 font-semibold text-heading whitespace-nowrap">
                        {row.companyName}
                      </td>
                      <td className={TD}>{row.planLabel}</td>
                      <td className={TD}>{fmtDate(row.canceledAt)}</td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right tabular-nums whitespace-nowrap",
                          row.monthlyCents === null
                            ? "text-muted-foreground italic"
                            : "font-semibold text-heading",
                        )}
                      >
                        {moneyOrUnpriced(row.monthlyCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <p className="text-xs text-muted-foreground">
          {churn90dCount} cancellation{plural(churn90dCount)} in the last 90 days.
        </p>

        {/* The rate is the number an owner most wants and the one we cannot observe. */}
        <div className="rounded-lg border border-border bg-muted/30 p-3 flex gap-2.5">
          <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
          <p className="text-xs text-muted-foreground">
            No churn rate, retention or trial-to-paid conversion percentage is shown. Each needs the
            paying population as it stood at the start of a window, and{" "}
            <code className="font-mono">companies</code> holds current state only — there is no
            subscription or status history to measure against. A count and the dollars attached to it
            are observable; a rate would be arithmetic on a denominator we invented.
          </p>
        </div>

        {/* Empty means absent, not an empty card. */}
        {leavingAtPeriodEnd.length > 0 && (
          <div className="space-y-2 pt-1">
            <SectionHeader
              icon={CalendarClock}
              title="Leaving at period end"
              source="companies.canceled_at set while the tenant is still billable"
            />
            <div className="rounded-lg border border-border overflow-x-auto">
              <table className="w-full text-sm min-w-[480px]">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th scope="col" className={TH}>Company</th>
                    <th scope="col" className={TH}>Leaves</th>
                    <th scope="col" className={cn(TH, "text-right")}>Monthly</th>
                  </tr>
                </thead>
                <tbody>
                  {leavingAtPeriodEnd.map((row) => (
                    <tr key={row.companyId} className="border-b border-border last:border-0 hover:bg-muted/40">
                      <td className="px-4 py-2.5 font-semibold text-heading whitespace-nowrap">
                        {row.companyName}
                      </td>
                      <td className={TD}>{fmtDate(row.leavesAt)}</td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right tabular-nums whitespace-nowrap",
                          row.monthlyCents === null
                            ? "text-muted-foreground italic"
                            : "font-semibold text-heading",
                        )}
                      >
                        {moneyOrUnpriced(row.monthlyCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* 5 — DATA QUALITY. Decisions for the owner, stated neutrally. */}
      <div className="p-4 space-y-3">
        <SectionHeader
          icon={ClipboardList}
          title="Data quality"
          source="Disagreements between companies.status, companies.plan and the dates on the same row"
        />

        {dataQuality.length === 0 ? (
          <NoneLine>Every tenant&rsquo;s status, plan and dates agree.</NoneLine>
        ) : (
          <ul className="space-y-2">
            {dataQuality.map((row) => (
              <li
                key={row.id}
                className="rounded-lg border border-border p-3 flex flex-wrap items-start gap-x-3 gap-y-1"
              >
                <Badge variant={DQ_BADGE[row.tone]} className="shrink-0">
                  {row.companyNames.length}
                </Badge>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-semibold text-heading">{row.label}</p>
                  <p className="text-xs text-muted-foreground">{row.detail}</p>
                  {row.companyNames.length > 0 && (
                    <p className="text-xs font-medium text-foreground">
                      {row.companyNames.join(", ")}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export default PlatformRevenuePanel;
