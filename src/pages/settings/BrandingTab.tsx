import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useSignedUrl } from "@/hooks/useSignedUrl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, ExternalLink, Save, Image as ImageIcon } from "lucide-react";

interface BrandingSettings {
  brand_main_color: string;
  brand_accent_color: string;
  logo_path: string | null;
  email_header_text: string;
  email_footer_text: string;
}

const DEFAULT: BrandingSettings = {
  // Must match the live theme (src/index.css --primary / --brand-accent).
  // These previously defaulted to the pre-2026-08-23 teal palette, so opening
  // this tab and pressing Save wrote stale colours over the company's brand.
  brand_main_color: "#0066FF",
  brand_accent_color: "#FFD400",
  logo_path: null,
  email_header_text: "",
  email_footer_text: "",
};

export default function BrandingTab({ onNavigateToBusinessProfiles }: { onNavigateToBusinessProfiles?: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [state, setState] = useState<BrandingSettings>(DEFAULT);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("brand_main_color, brand_accent_color, logo_path, email_header_text, email_footer_text")
        .maybeSingle();
      if (error) {
        toast({ title: "Couldn't load branding", description: error.message, variant: "destructive" });
      } else if (data) {
        setState({
          brand_main_color: data.brand_main_color ?? DEFAULT.brand_main_color,
          brand_accent_color: data.brand_accent_color ?? DEFAULT.brand_accent_color,
          logo_path: data.logo_path,
          email_header_text: data.email_header_text ?? "",
          email_footer_text: data.email_footer_text ?? "",
        });
      }
      setLoading(false);
    })();
  }, []);

  const logoUrl = useSignedUrl(state.logo_path);

  const save = async () => {
    setSaving(true);
    // Upsert (not update): update() on a missing row "succeeds" with 0 rows
    // affected — a silent no-op. Upsert guarantees the singleton exists.
    // The row is keyed on company_id, which defaults to the caller's tenant.
    const { error } = await supabase
      .from("company_settings")
      .upsert({
        brand_main_color: state.brand_main_color,
        brand_accent_color: state.brand_accent_color,
        email_header_text: state.email_header_text,
        email_footer_text: state.email_footer_text,
        updated_at: new Date().toISOString(),
      }, { onConflict: "company_id" });
    setSaving(false);
    if (error) {
      toast({ title: "Couldn't save branding", description: error.message, variant: "destructive" });
    } else {
      // Document headers, CollectDeposit, InvoiceCreate etc. read colors from
      // this key — invalidate so they re-render without waiting for staleness.
      await queryClient.invalidateQueries({ queryKey: ["company-settings"] });
      toast({ title: "Branding saved" });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Branding</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Colors used across the app, on quote / invoice / job documents, and in emails.
        </p>
      </div>

      {/* Colors */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Brand colors</CardTitle>
          <CardDescription>Used as the accent on generated documents and email highlights.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Primary color</Label>
              <div className="flex items-center gap-3">
                <input
                  type="color"
                  value={state.brand_main_color}
                  onChange={(e) => setState((s) => ({ ...s, brand_main_color: e.target.value }))}
                  className="h-10 w-14 rounded cursor-pointer border border-border"
                />
                <Input
                  value={state.brand_main_color}
                  onChange={(e) => setState((s) => ({ ...s, brand_main_color: e.target.value }))}
                  className="font-mono text-sm max-w-[140px]"
                />
                <div className="h-8 flex-1 rounded" style={{ backgroundColor: state.brand_main_color }} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Accent color</Label>
              <div className="flex items-center gap-3">
                <input
                  type="color"
                  value={state.brand_accent_color}
                  onChange={(e) => setState((s) => ({ ...s, brand_accent_color: e.target.value }))}
                  className="h-10 w-14 rounded cursor-pointer border border-border"
                />
                <Input
                  value={state.brand_accent_color}
                  onChange={(e) => setState((s) => ({ ...s, brand_accent_color: e.target.value }))}
                  className="font-mono text-sm max-w-[140px]"
                />
                <div className="h-8 flex-1 rounded" style={{ backgroundColor: state.brand_accent_color }} />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Logo (read-linked to Business Profiles) */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Company logo</CardTitle>
          <CardDescription>Managed in Business Profiles so it stays in sync everywhere it appears.</CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-4">
          <div className="h-20 w-20 rounded-lg border border-border bg-muted/40 flex items-center justify-center overflow-hidden shrink-0">
            {logoUrl ? (
              <img src={logoUrl} alt="Company logo" className="h-full w-full object-contain" />
            ) : (
              <ImageIcon className="h-6 w-6 text-muted-foreground/50" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm text-muted-foreground">
              {state.logo_path ? "Current logo shown at left." : "No logo uploaded yet."}
            </p>
            {onNavigateToBusinessProfiles && (
              <Button variant="outline" size="sm" className="mt-2 gap-1.5" onClick={onNavigateToBusinessProfiles}>
                <ExternalLink className="h-3.5 w-3.5" /> Edit in Business Profiles
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Email header/footer */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Email header &amp; footer</CardTitle>
          <CardDescription>
            Appears at the top and bottom of app emails (receipts, notifications, welcome messages). Plain text only.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label>Header text</Label>
            <Textarea
              rows={2}
              placeholder="e.g. Florida's Best Pools — Professional Pool Service"
              value={state.email_header_text}
              onChange={(e) => setState((s) => ({ ...s, email_header_text: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Footer text</Label>
            <Textarea
              rows={3}
              placeholder="e.g. Questions? Reply to this email or call (555) 555-5555."
              value={state.email_footer_text}
              onChange={(e) => setState((s) => ({ ...s, email_footer_text: e.target.value }))}
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={save} disabled={saving} className="gap-1.5">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </div>
  );
}