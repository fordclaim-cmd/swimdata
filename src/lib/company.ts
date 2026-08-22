import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/**
 * Single source of truth for the company brand/identity strings used
 * across the app. Public/pre-auth pages should import these constants
 * directly. Authenticated pages can call `useCompanyName()` to prefer
 * the value stored in `company_settings` and fall back to the constant.
 */
export const DEFAULT_COMPANY_NAME = "Florida's Best Pools";
export const DEFAULT_COMPANY_EMAIL = "support@floridasbestpools.com";
/** Public origin where this standalone CRM is hosted (Vercel). */
export const DEFAULT_COMPANY_DOMAIN = "swimdata-crm.vercel.app";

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