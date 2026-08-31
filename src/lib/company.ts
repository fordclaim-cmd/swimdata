import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/**
 * Company / brand identity strings.
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE: a fallback must never be a DIFFERENT
 * tenant's identity. `DEFAULT_COMPANY_NAME` used to be the fallback for every
 * tenant-facing surface, so any tenant whose own name could not be read was
 * shown "Florida's Best Pools" — another tenant of this platform — on its
 * sidebar and on quotes a homeowner receives.
 *
 * That was not a rare edge. Measured against the live database on 2026-08-27:
 * 23 of the 26 `companies` rows have no `company_settings` row at all, so the
 * lookup those surfaces perform returns nothing and the hardcoded fallback is
 * what 23 of 26 tenants actually see.
 *
 * Resolve a tenant's name with `useCompanyIdentity()` / `useCompanyName()`.
 * They read `company_settings.company_name` first (the tenant's chosen trading
 * name) and fall back to the tenant's OWN `companies.name` (NOT NULL, so it is
 * present for all 26). If neither resolves, render nothing or `PRODUCT_NAME` —
 * never a hardcoded company.
 */

/**
 * The product itself. Tenant-agnostic, so it is safe as a last-resort label on
 * a surface that would look broken while blank (page titles, app chrome).
 */
export const PRODUCT_NAME = "OnePolerApp";

/**
 * The operator of the platform, named on the PRE-AUTH legal pages (privacy
 * policy, terms) where the party being described genuinely is the company that
 * runs the service rather than the signed-in tenant.
 *
 * NEVER use this as a fallback for a tenant's own name.
 */
export const PLATFORM_OPERATOR_NAME = "Florida's Best Pools";

/**
 * @deprecated Ambiguous — it reads like "the default name of a company", which
 * is exactly how it came to be pasted into tenant-facing surfaces. Kept only so
 * the pre-auth pages that legitimately name the operator keep compiling. Use
 * `PLATFORM_OPERATOR_NAME` (operator of record) or `PRODUCT_NAME` (neutral
 * label), and never either one as the fallback for a tenant's own name.
 */
export const DEFAULT_COMPANY_NAME = PLATFORM_OPERATOR_NAME;
export const DEFAULT_COMPANY_EMAIL = "support@floridasbestpools.com";
/**
 * Public origin where this product is hosted.
 *
 * Was "swimdata-crm.vercel.app", the pre-rename Vercel host. This is not a
 * label: it is the ONLY input to the `<link rel="canonical">` and `og:url`
 * tags on /auth, /privacy and /terms, so every pre-auth page was telling
 * search engines and link unfurlers that the canonical version of itself
 * lived on the legacy domain — which then outranks the real one and receives
 * the traffic. www.onepolerapp.com is the primary custom domain (README,
 * "Deployment"); the Vercel host still resolves and redirects to it.
 */
export const DEFAULT_COMPANY_DOMAIN = "www.onepolerapp.com";

export interface CompanyIdentity {
  /**
   * The signed-in tenant's own name, or "" when it cannot be resolved.
   * Guaranteed never to be some other tenant's name.
   */
  name: string;
  /** Which column `name` came from; null when unresolved. */
  source: "company_settings" | "companies" | null;
  loading: boolean;
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolve the signed-in tenant's own display name.
 *
 * Order: `company_settings.company_name` (what the tenant typed in
 * Settings > Company, and what documents/branding read) then `companies.name`
 * (what provisioning wrote at signup, and what the platform console reads).
 * Both queries are scoped by `company_id`/`id` as well as by RLS, so neither
 * can return a row belonging to another tenant.
 *
 * Errors resolve to "" rather than to a substitute name: a blank header is a
 * cosmetic bug, another company's name on a customer's quote is not.
 */
export function useCompanyIdentity(): CompanyIdentity {
  const { user, companyId } = useAuth();
  const { data, isLoading } = useQuery({
    queryKey: ["company-identity", companyId],
    enabled: !!user && !!companyId,
    staleTime: 30 * 60 * 1000,
    queryFn: async (): Promise<{ name: string; source: CompanyIdentity["source"] }> => {
      const [settings, company] = await Promise.all([
        supabase
          .from("company_settings")
          .select("company_name")
          .eq("company_id", companyId!)
          .maybeSingle(),
        supabase.from("companies").select("name").eq("id", companyId!).maybeSingle(),
      ]);
      const settingsName = settings.error ? "" : clean(settings.data?.company_name);
      if (settingsName) return { name: settingsName, source: "company_settings" };
      const companiesName = company.error ? "" : clean(company.data?.name);
      if (companiesName) return { name: companiesName, source: "companies" };
      return { name: "", source: null };
    },
  });
  return {
    name: data?.name ?? "",
    source: data?.source ?? null,
    loading: isLoading,
  };
}

/**
 * The signed-in tenant's own name, or "" when it cannot be resolved.
 * The caller decides what to render in place of "" — see `PRODUCT_NAME`.
 */
export function useCompanyName(): string {
  return useCompanyIdentity().name;
}