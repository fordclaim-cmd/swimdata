import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  Check, CreditCard, ExternalLink, Loader2, AlertTriangle, Sparkles,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  plans, getPlan, priceLabel, priceLabelAnnual, poolLimitLabel,
  ANNUAL_SAVING_PCT, type PlanId,
} from "@/marketing/plans";
import { isNative } from "@/lib/native";
import NativePlanNotice from "@/components/NativePlanNotice";

/**
 * Settings → Billing. The tenant's own view of what they pay for.
 *
 * This closed the last gap in the purchase flow: a company could be created,
 * charged and moved between plans, but had nowhere in the product to SEE any
 * of it — no current plan, no usage against the cap, no invoice history, no way
 * to change a card. Everything was already in `companies` and `v_company_usage`
 * and simply had no reader.
 *
 * Two rules this screen follows:
 *
 * 1. IT NEVER DECIDES WHAT SOMEONE PAYS FOR. Clicking a plan opens a Stripe
 *    Checkout session; the plan only actually changes when
 *    `stripe-platform-webhook` receives the event. The browser's return trip is
 *    a UI hint, not proof of payment, so a `?checkout=success` landing refetches
 *    and reports what the SERVER says — it never writes `plan` itself.
 *
 * 2. IT DEGRADES HONESTLY WHEN BILLING IS UNCONFIGURED. Until the owner sets
 *    STRIPE_SECRET_KEY and the STRIPE_PRICE_* ids, the edge functions answer
 *    503 "Billing is not configured yet." That surfaces as a plain notice
 *    instead of a dead button, because an unconfigured install is the normal
 *    state of a fresh deployment, not an error.
 */

interface Usage {
  plan: string;
  status: string;
  trial_ends_at: string | null;
  current_period_end: string | null;
  pool_limit: number | null;
  pool_count: number;
  user_count: number;
}

type Interval = "month" | "year";

const STATUS_LABEL: Record<string, { label: string; tone: string }> = {
  trialing: { label: "Trial", tone: "bg-primary/10 text-primary border-primary/20" },
  active: { label: "Active", tone: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20" },
  past_due: { label: "Past due", tone: "bg-amber-500/10 text-amber-600 border-amber-500/20" },
  canceled: { label: "Canceled", tone: "bg-muted text-muted-foreground border-border" },
  suspended: { label: "Suspended", tone: "bg-destructive/10 text-destructive border-destructive/20" },
};

function fmtDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : format(d, "MMM d, yyyy");
}

/** Reads `{ error }` out of a functions.invoke failure, whatever shape it took. */
async function readInvokeError(err: unknown): Promise<string | null> {
  const ctx = (err as { context?: Response })?.context;
  if (ctx && typeof ctx.json === "function") {
    try {
      const body = await ctx.json();
      if (body?.message && body?.error === "already_subscribed") return String(body.message);
      if (body?.error) return String(body.error);
    } catch {
      /* not JSON — fall through to the generic message */
    }
  }
  return err instanceof Error ? err.message : null;
}

export default function BillingTab() {
  const { isAdmin, companyId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [interval, setInterval] = useState<Interval>("month");

  const { data: usage, isLoading } = useQuery({
    queryKey: ["company-usage", companyId],
    enabled: !!companyId,
    staleTime: 30 * 1000,
    queryFn: async (): Promise<Usage | null> => {
      const { data, error } = await supabase
        .from("v_company_usage")
        .select("plan, status, trial_ends_at, current_period_end, pool_limit, pool_count, user_count")
        .eq("company_id", companyId!)
        .maybeSingle();
      if (error) throw error;
      return (data as Usage) ?? null;
    },
  });

  // Returning from Stripe. Refetch and report the server's view; never assume
  // success just because the redirect said so.
  const checkout = searchParams.get("checkout");
  useEffect(() => {
    if (!checkout) return;
    if (checkout === "success") {
      toast({
        title: "Payment received",
        description: "Your plan updates as soon as Stripe confirms it — usually a few seconds.",
      });
      queryClient.invalidateQueries({ queryKey: ["company-usage", companyId] });
      queryClient.invalidateQueries({ queryKey: ["company", companyId] });
    } else if (checkout === "cancelled") {
      toast({ title: "Checkout cancelled", description: "No charge was made." });
    }
    const next = new URLSearchParams(searchParams);
    next.delete("checkout");
    next.delete("session_id");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkout]);

  const startCheckout = useMutation({
    mutationFn: async (planId: PlanId) => {
      const { data, error } = await supabase.functions.invoke("create-subscription-checkout", {
        body: { plan_id: planId, interval },
      });
      if (error) throw error;
      if (!data?.url) throw new Error("Checkout session did not return a URL.");
      return data.url as string;
    },
    onSuccess: (url) => {
      // Full navigation, not a new tab: Stripe Checkout owns the page until it
      // redirects back to /settings?tab=billing.
      window.location.href = url;
    },
    onError: async (err) => {
      const message = (await readInvokeError(err)) ?? "Could not start checkout.";
      toast({ variant: "destructive", title: "Checkout unavailable", description: message });
    },
  });

  const openPortal = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("billing-portal", { body: {} });
      if (error) throw error;
      if (!data?.url) throw new Error("Billing portal did not return a URL.");
      return data.url as string;
    },
    onSuccess: (url) => {
      window.location.href = url;
    },
    onError: async (err) => {
      const message = (await readInvokeError(err)) ?? "Could not open the billing portal.";
      toast({ variant: "destructive", title: "Billing portal unavailable", description: message });
    },
  });

  const currentPlanId = usage?.plan ?? "free";
  const currentPlan = getPlan(currentPlanId);
  const status = usage?.status ?? "trialing";
  const statusMeta = STATUS_LABEL[status] ?? STATUS_LABEL.trialing!;

  const poolCount = Number(usage?.pool_count ?? 0);
  const poolLimit = usage?.pool_limit ?? null;
  const overLimit = poolLimit !== null && poolCount > poolLimit;
  const pctUsed = useMemo(() => {
    if (poolLimit === null || poolLimit === 0) return 0;
    return Math.min(100, Math.round((poolCount / poolLimit) * 100));
  }, [poolCount, poolLimit]);

  const renewsOn = fmtDate(usage?.current_period_end ?? null);
  const trialEndsOn = fmtDate(usage?.trial_ends_at ?? null);

  const loginOnly = isNative();

  if (!isAdmin) {
    return (
      <div className="space-y-2">
        <h2 className="text-xl font-bold text-foreground">Billing</h2>
        <p className="text-sm text-muted-foreground">
          Only the account owner can view or change billing. Ask them to update the plan for you.
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Billing</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Your plan, what you're using, and your payment details.
        </p>
      </div>

      {/* ---- Current plan ---- */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-base">
                {currentPlan.name} plan
                <Badge variant="outline" className={statusMeta.tone}>{statusMeta.label}</Badge>
              </CardTitle>
              <CardDescription className="mt-1">
                {currentPlan.price === 0
                  ? "Free forever, no card required."
                  : `${priceLabel(currentPlan)}/mo · ${poolLimitLabel(currentPlan)}`}
              </CardDescription>
            </div>
            {usage && !loginOnly && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => openPortal.mutate()}
                disabled={openPortal.isPending}
                className="gap-1.5"
              >
                {openPortal.isPending
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <CreditCard className="h-3.5 w-3.5" />}
                Manage payment
                <ExternalLink className="h-3 w-3 opacity-60" />
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {status === "trialing" && trialEndsOn && (
            <p className="text-sm text-muted-foreground">
              Trial ends <span className="font-semibold text-foreground">{trialEndsOn}</span>.
            </p>
          )}
          {status === "active" && renewsOn && (
            <p className="text-sm text-muted-foreground">
              Renews <span className="font-semibold text-foreground">{renewsOn}</span>.
            </p>
          )}
          {status === "past_due" && (
            <p className="flex items-start gap-2 text-sm text-amber-600">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              A payment failed. Your routes keep running — update your card to avoid interruption.
            </p>
          )}

          <Separator />

          {/* Pool usage against the cap. This is the number that decides the plan. */}
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium text-foreground">Pools</span>
              <span className="tabular-nums text-muted-foreground">
                {poolCount.toLocaleString()}
                {poolLimit === null ? " · unlimited" : ` / ${poolLimit.toLocaleString()}`}
              </span>
            </div>
            {poolLimit !== null && (
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuenow={pctUsed}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Pools used against your plan limit"
              >
                <div
                  className={`h-full rounded-full transition-all ${overLimit ? "bg-destructive" : "bg-primary"}`}
                  style={{ width: `${Math.max(pctUsed, 2)}%` }}
                />
              </div>
            )}
            {overLimit && (
              <p className="flex items-start gap-2 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                You're over the {currentPlan.name} limit by {(poolCount - poolLimit!).toLocaleString()}.
                Upgrade to keep adding pools.
              </p>
            )}
          </div>

          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="font-medium text-foreground">Team logins</span>
            <span className="tabular-nums text-muted-foreground">
              {Number(usage?.user_count ?? 0).toLocaleString()}
              {currentPlan.userLimit === null ? " · unlimited" : ` / ${currentPlan.userLimit}`}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* ---- Change plan ---- */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-foreground">Change plan</h3>
          <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5" role="group">
            {(["month", "year"] as Interval[]).map((i) => (
              <button
                key={i}
                type="button"
                onClick={() => setInterval(i)}
                aria-pressed={interval === i}
                className={
                  "rounded-md px-3 py-1 text-xs font-semibold transition-colors " +
                  (interval === i
                    ? "bg-card text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground")
                }
              >
                {i === "month" ? "Monthly" : `Annual · save ${ANNUAL_SAVING_PCT}%`}
              </button>
            ))}
          </div>
        </div>

        {loginOnly && <NativePlanNotice className="mb-4" />}

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((p) => {
            const isCurrent = p.id === currentPlanId;
            const isFree = p.price === 0;
            const price = interval === "year" ? priceLabelAnnual(p) : priceLabel(p);
            return (
              <Card
                key={p.id}
                className={isCurrent ? "border-primary/40 ring-1 ring-primary/20" : undefined}
              >
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-sm">{p.name}</CardTitle>
                    {isCurrent ? (
                      <Badge variant="outline" className="border-primary/20 bg-primary/10 text-primary">
                        Current
                      </Badge>
                    ) : p.popular ? (
                      <Badge variant="outline" className="gap-1">
                        <Sparkles className="h-3 w-3" /> Popular
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex items-baseline gap-1 pt-1">
                    <span className="text-2xl font-bold tabular-nums text-foreground">{price}</span>
                    {!isFree && <span className="text-xs text-muted-foreground">/mo</span>}
                  </div>
                  <CardDescription className="text-xs">{p.blurb}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <ul className="space-y-1.5">
                    {p.features.slice(0, 4).map((f) => (
                      <li key={f} className="flex items-start gap-2 text-xs text-muted-foreground">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                        {f}
                      </li>
                    ))}
                  </ul>
                  {isCurrent ? (
                    <Button variant="outline" size="sm" className="w-full" disabled>
                      Your plan
                    </Button>
                  ) : loginOnly ? null : isFree ? (
                    // Downgrading to free is a cancellation, and cancellations
                    // belong in Stripe's portal where the wording and the
                    // end-of-period date are handled properly.
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full"
                      onClick={() => openPortal.mutate()}
                      disabled={openPortal.isPending}
                    >
                      Cancel in portal
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      className="w-full"
                      onClick={() => startCheckout.mutate(p.id as PlanId)}
                      disabled={startCheckout.isPending}
                    >
                      {startCheckout.isPending && startCheckout.variables === p.id && (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      )}
                      Choose {p.name}
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        <p className="mt-3 text-xs text-muted-foreground">
          Payments are handled by Stripe. We never see or store your card details.
        </p>
      </div>
    </div>
  );
}
