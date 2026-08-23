import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/**
 * The signed-in user's tenant — the `companies` row.
 *
 * Before this existed the app never read `companies` at all (zero
 * `.from("companies")` call sites), which meant `status`, `plan` and
 * `trial_ends_at` were written at signup and then ignored forever: a trial
 * that expired did nothing, and a plan's limits were unenforced. This hook is
 * the single read point that makes those columns mean something.
 */

export type CompanyStatus = "trialing" | "active" | "past_due" | "canceled" | "suspended";
export type PlanId = "starter" | "growth";

export interface Company {
  id: string;
  name: string;
  slug: string;
  status: CompanyStatus;
  plan: string;
  trial_ends_at: string | null;
  addon_photo_app: boolean;
  stripe_platform_customer_id: string | null;
  stripe_connect_account_id: string | null;
  connect_charges_enabled: boolean;
  connect_payouts_enabled: boolean;
  timezone: string;
}

export interface CompanyAccess {
  company: Company | null;
  loading: boolean;
  /** Days left in trial; 0 once expired, null when not trialing. */
  trialDaysLeft: number | null;
  /** Trial has run out and no paid subscription replaced it. */
  trialExpired: boolean;
  /** The tenant may use the product right now. */
  hasAccess: boolean;
  /** Why access is blocked, for the paywall copy. */
  blockedReason: "trial_expired" | "past_due" | "canceled" | "suspended" | "no_company" | null;
}

function daysBetween(from: Date, to: Date): number {
  return Math.ceil((to.getTime() - from.getTime()) / 86_400_000);
}

export function useCompany(): CompanyAccess {
  const { user, companyId } = useAuth();

  const { data, isLoading } = useQuery({
    queryKey: ["company", companyId],
    enabled: !!user && !!companyId,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<Company | null> => {
      const { data, error } = await supabase
        .from("companies")
        .select(
          // Kept as one literal: a concatenated select widens to `string`, which
          // defeats PostgREST's response typing and yields GenericStringError.
          "id, name, slug, status, plan, trial_ends_at, addon_photo_app, stripe_platform_customer_id, stripe_connect_account_id, connect_charges_enabled, connect_payouts_enabled, timezone",
        )
        .eq("id", companyId!)
        .maybeSingle();
      if (error) throw error;
      return (data as Company) ?? null;
    },
  });

  const company = data ?? null;

  if (!company) {
    return {
      company: null,
      loading: isLoading,
      trialDaysLeft: null,
      trialExpired: false,
      // Don't lock anyone out while we're still loading, or when the row is
      // simply unreadable — a paywall must never be the failure mode of a
      // network blip. Access is denied only on a definite, known state.
      hasAccess: true,
      blockedReason: isLoading || !companyId ? null : "no_company",
    };
  }

  const trialing = company.status === "trialing";
  const trialEnds = company.trial_ends_at ? new Date(company.trial_ends_at) : null;
  const trialDaysLeft = trialing && trialEnds ? Math.max(0, daysBetween(new Date(), trialEnds)) : null;
  const trialExpired = trialing && !!trialEnds && trialEnds.getTime() <= Date.now();

  let blockedReason: CompanyAccess["blockedReason"] = null;
  if (trialExpired) blockedReason = "trial_expired";
  else if (company.status === "past_due") blockedReason = "past_due";
  else if (company.status === "canceled") blockedReason = "canceled";
  else if (company.status === "suspended") blockedReason = "suspended";

  return {
    company,
    loading: isLoading,
    trialDaysLeft,
    trialExpired,
    // `past_due` intentionally keeps access: dunning should nag, not lock a
    // pool company out of today's route because a card expired overnight.
    hasAccess: blockedReason === null || blockedReason === "past_due",
    blockedReason,
  };
}
