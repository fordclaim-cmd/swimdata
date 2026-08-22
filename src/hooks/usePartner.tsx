import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

export interface PartnerCompany {
  id: string;
  name: string;
  default_rev_share_type: "flat" | "percent";
  default_rev_share_value: number;
  active: boolean;
}

export function usePartner() {
  const { user, role, loading: authLoading } = useAuth();
  const [company, setCompany] = useState<PartnerCompany | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (authLoading) return;
    if (!user || role !== "partner") {
      setCompany(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      const { data: pu } = await supabase
        .from("partner_users")
        .select("partner_company_id")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!pu?.partner_company_id) {
        if (!cancelled) {
          setCompany(null);
          setLoading(false);
        }
        return;
      }

      const { data: pc } = await supabase
        .from("partner_companies")
        .select("id, name, default_rev_share_type, default_rev_share_value, active")
        .eq("id", pu.partner_company_id)
        .maybeSingle();

      if (!cancelled) {
        setCompany(pc as PartnerCompany | null);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, role, authLoading]);

  return { company, loading: loading || authLoading, isPartner: role === "partner" };
}
