import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import {
  AlertTriangle,
  Building2,
  CreditCard,
  Hourglass,
  Info,
  RefreshCw,
  Search,
  ShieldCheck,
  TrendingDown,
} from "lucide-react";
import MobileHeader from "@/components/MobileHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  attentionOf,
  fetchPlatformOverview,
  LIFECYCLE_LABELS,
  PlatformForbiddenError,
  REVENUE_NOT_PLUMBED,
  rollUp,
  sortByAttention,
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
 * Every figure below names the column it comes from. Two things the data does
 * that this screen deliberately does not smooth over:
 *
 *   * PAYING can legitimately be zero. A revenue screen showing 0 is correct
 *     and useful; one that finds something friendlier to show instead is not.
 *   * `status = 'active'` is not proof of payment. A tenant can read active
 *     with no Stripe subscription behind it because the status was set by
 *     hand. That is surfaced as its own state, with its own count, on the
 *     first screenful — not folded into paying and not quietly dropped.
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

const STATE_FILTERS: Array<{ key: LifecycleState | "all"; label: string }> = [
  { key: "all", label: "All" },
  { key: "paying", label: "Paying" },
  { key: "trialing", label: "Trialing" },
  { key: "trial_expired", label: "Trial expired" },
  { key: "active_without_subscription", label: "Active, no subscription" },
  { key: "past_due", label: "Past due" },
  { key: "canceled", label: "Canceled" },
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

  const rows = useMemo<PlatformCompany[]>(() => data?.companies ?? [], [data]);
  const totals = useMemo(() => rollUp(rows), [rows]);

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
            {/* The three the owner named, then the one that actually costs money. */}
            <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
              <Tile
                label="Sign-ups"
                value={totals.signUpsTotal}
                detail={`${totals.signUpsLast30Days} in the last 30 days`}
                source="Rows in companies, by created_at"
                icon={Building2}
              />
              <Tile
                label="Trials"
                value={totals.trialsActive}
                detail={
                  totals.trialsEndingWithin7Days > 0
                    ? `${totals.trialsEndingWithin7Days} ending within 7 days`
                    : "None ending within 7 days"
                }
                source="status = trialing and trial_ends_at in the future"
                icon={Hourglass}
                tone={totals.trialsEndingWithin7Days > 0 ? "warning" : "neutral"}
              />
              <Tile
                label="Paying"
                value={totals.paying}
                detail={
                  totals.paying === 0
                    ? "No company is paying us yet"
                    : `${totals.pastDue} past due · ${totals.canceled} canceled`
                }
                source="status = active AND a real stripe_subscription_id — status alone is not proof"
                icon={CreditCard}
                tone={totals.paying > 0 ? "good" : "neutral"}
              />
              <Tile
                label="Trials lost"
                value={totals.trialsExpiredUnconverted}
                detail={
                  totals.trialsExpiredUnconverted === 0
                    ? "No trial has lapsed"
                    : "Ended without converting"
                }
                source="status = trialing with trial_ends_at already past"
                icon={TrendingDown}
                tone={totals.trialsExpiredUnconverted > 0 ? "critical" : "neutral"}
              />
            </div>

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

            {/* Secondary counts. Grounded the same way; just less urgent. */}
            <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
              <Tile
                label="Active, no sub"
                value={totals.activeWithoutSubscription}
                source="status = active with stripe_subscription_id null"
                icon={AlertTriangle}
                tone={totals.activeWithoutSubscription > 0 ? "warning" : "neutral"}
              />
              <Tile label="Past due" value={totals.pastDue} source="companies.status" icon={CreditCard} />
              <Tile label="Canceled" value={totals.canceled} source="companies.status" icon={CreditCard} />
              <Tile
                label="Pools managed"
                value={totals.poolsUnderManagement.toLocaleString()}
                source="Active bodies_of_water on active properties, all tenants"
                icon={Building2}
              />
              <Tile
                label="Seats in use"
                value={totals.seatsInUse.toLocaleString()}
                source="profiles where active is not false, all tenants"
                icon={Building2}
              />
            </div>

            {/* What we cannot show, said out loud rather than approximated. */}
            <div className="rounded-xl border border-border bg-muted/30 p-3 flex gap-2.5">
              <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
              <p className="text-xs text-muted-foreground">{REVENUE_NOT_PLUMBED}</p>
            </div>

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
                  <table className="w-full text-sm min-w-[880px]">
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
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((row) => {
                        const attention = attentionOf(row);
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
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                              {row.plan}
                              <span className="text-xs"> / {row.plan_interval}</span>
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
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <p className="text-[11px] text-muted-foreground">
                Sorted by what needs attention: lapsed trials first, then billing problems, then the
                active-with-no-subscription discrepancy, then trials about to end, then tenants that
                have gone quiet. Healthy paying accounts sort last.
              </p>
            </div>
          </>
        )}
      </div>
    </>
  );
}
