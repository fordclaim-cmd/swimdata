import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function DocumentCompanyHeader() {
  const { data: company } = useQuery({
    queryKey: ["company-settings"],
    queryFn: async () => {
      const { data } = await supabase
        .from("company_settings")
        .select("company_name, phone, email, website")
        .limit(1)
        .single();
      return data;
    },
  });

  const { data: styleSettings } = useQuery({
    queryKey: ["document-style-settings"],
    queryFn: async () => {
      const { data } = await supabase
        .from("document_settings")
        .select("style_show_company_name, style_show_company_phone, style_show_company_email, style_show_company_website, style_show_client_phone")
        .eq("id", 1)
        .single();
      return data;
    },
  });

  if (!company || !styleSettings) return null;

  const showName = styleSettings.style_show_company_name !== false;
  const showPhone = styleSettings.style_show_company_phone !== false;
  const showEmail = styleSettings.style_show_company_email !== false;
  const showWebsite = styleSettings.style_show_company_website !== false;

  const hasAnything = (showName && company.company_name) ||
    (showPhone && company.phone) ||
    (showEmail && company.email) ||
    (showWebsite && company.website);

  if (!hasAnything) return null;

  return (
    <div className="text-sm space-y-0.5">
      {showName && company.company_name && (
        <p className="font-bold text-foreground text-base">{company.company_name}</p>
      )}
      {showPhone && company.phone && (
        <p className="text-muted-foreground">{company.phone}</p>
      )}
      {showEmail && company.email && (
        <p className="text-muted-foreground">{company.email}</p>
      )}
      {showWebsite && company.website && (
        <p className="text-muted-foreground">{company.website}</p>
      )}
    </div>
  );
}
