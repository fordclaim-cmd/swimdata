import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSignedUrl } from "@/hooks/useSignedUrl";

/**
 * Company header block for customer-facing documents (quotes, invoices, jobs).
 *
 * Two behaviours changed here, both because they were silently costing the
 * customer their branding:
 *
 * 1. THE LOGO NOW RENDERS. `company_settings.logo_path` was uploaded on the
 *    Branding tab and shown in the sidebar, but never on a document — so the
 *    logo a pool company uploaded appeared to them and to nobody else.
 *    `document_settings.style_logo_size` and `style_header_layout` already
 *    existed for exactly this and were unused.
 *
 * 2. IT NO LONGER DISAPPEARS WHEN SETTINGS ARE MISSING. The old guard was
 *    `if (!company || !styleSettings) return null`, so a tenant with no
 *    document_settings row got NO company header on any document at all —
 *    silently, with nothing to indicate why. Missing settings now mean
 *    "show the defaults", which is what an unconfigured account should get.
 */

type Layout = "left" | "center" | "right";

const LOGO_HEIGHT: Record<string, string> = {
  small: "h-10",
  medium: "h-14",
  large: "h-20",
};

const ALIGN: Record<Layout, string> = {
  left: "items-start text-left",
  center: "items-center text-center",
  right: "items-end text-right",
};

export function DocumentCompanyHeader() {
  const { data: company, isLoading: companyLoading } = useQuery({
    // Its own key, because this select is narrow: sharing ["company-settings"]
    // handed the pages that read the whole row (the card surcharge above all)
    // this five-column row instead. The prefix still gets the Settings tabs'
    // invalidations.
    queryKey: ["company-settings", "document-header"],
    queryFn: async () => {
      const { data, error: companySettingsError } = await supabase
        .from("company_settings")
        .select("company_name, phone, email, website, logo_path")
        .limit(1)
        .maybeSingle();
      if (companySettingsError) throw companySettingsError;
      return data;
    },
    staleTime: 5 * 60 * 1000,
  });

  const { data: styleSettings } = useQuery({
    queryKey: ["document-style-settings"],
    queryFn: async () => {
      const { data, error: documentSettingsError } = await supabase
        .from("document_settings")
        .select(
          "style_show_company_name, style_show_company_phone, style_show_company_email, style_show_company_website, style_header_layout, style_logo_size",
        )
        .limit(1)
        .maybeSingle();
      if (documentSettingsError) throw documentSettingsError;
      return data;
    },
    staleTime: 5 * 60 * 1000,
  });

  const logoUrl = useSignedUrl(company?.logo_path ?? null);

  // Wait for the company row, but never block on the style row — an account
  // without one still deserves a header.
  if (companyLoading || !company) return null;

  // `!== false` throughout: a null column and a missing row both mean "show".
  const showName = styleSettings?.style_show_company_name !== false;
  const showPhone = styleSettings?.style_show_company_phone !== false;
  const showEmail = styleSettings?.style_show_company_email !== false;
  const showWebsite = styleSettings?.style_show_company_website !== false;

  const layout = ((styleSettings?.style_header_layout as Layout) || "left") as Layout;
  const logoClass = LOGO_HEIGHT[styleSettings?.style_logo_size || "medium"] ?? LOGO_HEIGHT.medium;

  const hasText =
    (showName && company.company_name) ||
    (showPhone && company.phone) ||
    (showEmail && company.email) ||
    (showWebsite && company.website);

  if (!hasText && !logoUrl) return null;

  return (
    <div className={`flex flex-col gap-2 text-sm ${ALIGN[layout] ?? ALIGN.left}`}>
      {logoUrl && (
        <img
          src={logoUrl}
          alt={company.company_name ? `${company.company_name} logo` : "Company logo"}
          className={`${logoClass} w-auto object-contain`}
        />
      )}
      {hasText && (
        <div className="space-y-0.5">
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
      )}
    </div>
  );
}
