import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/**
 * Single source of truth for the company brand/identity strings used
 * across the app. Public/pre-auth pages should import these constants
 * directly. Authenticated pages can call `useCompanyName()` to prefer
 * the value stored in `company_settings` and fall back to the constant.
 */
// Product-level defaults only. The tenant's own name/email/domain live in
// `company_settings` and are what customer-facing documents must use — these
// are the pre-auth fallback for the product shell, never a specific customer.
export const DEFAULT_COMPANY_NAME = "Swimdata";
export const DEFAULT_COMPANY_EMAIL = "support@swimdata.app";
/** Canonical origin of this deployment. Empty in dev; set VITE_APP_URL in prod. */
export const APP_ORIGIN =
  import.meta.env.VITE_APP_URL ||
  (typeof window !== "undefined" ? window.location.origin : "");

/**
 * Read the company name from `company_settings` when the user is
 * authenticated (RLS on company_settings requires auth), otherwise
 * return the shared default. Never throws — falls back on error.
 */
export function useCompanyName(): string {
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: ["company-name"],
    enabled: !!user,
    staleTime: 30 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("company_name")
        .maybeSingle();
      if (error) return null;
      return data?.company_name ?? null;
    },
  });
  return data || DEFAULT_COMPANY_NAME;
}