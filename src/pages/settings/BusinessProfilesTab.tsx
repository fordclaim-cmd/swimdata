import { useEffect, useState, useMemo, useRef } from "react";
import PhoneInput from "@/components/PhoneInput";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { PRINT_UNAVAILABLE_TOAST, printCurrentPage } from "@/lib/print-document";
import { StorageImage } from "@/components/StorageImage";
import { compressImage } from "@/lib/image-compress";
import { tenantPath } from "@/lib/storage-paths";
import {
  CheckCircle2, LogOut, Save, Link2, Unlink, RefreshCw, Users, SlidersHorizontal,
  Bell, DatabaseBackup, UserCircle, Plug, Building2, Palette, Briefcase, Package,
  CreditCard, Receipt, Bot, CircleDot, Plus, Search, X, ChevronLeft, ChevronRight, Upload, Download, Pencil, Trash2,
  History, Eye, ExternalLink, Mail,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import AdminUsersTable from "@/components/admin/AdminUsersTable";
import AdminCustomFields from "@/components/admin/AdminCustomFields";
import AdminImportExport from "@/components/admin/AdminImportExport";
import AdminDuplicateCustomers from "@/components/admin/AdminDuplicateCustomers";
import PhotoCompressionBackfill from "@/components/admin/PhotoCompressionBackfill";
import LocationCoordsBackfill from "@/components/admin/LocationCoordsBackfill";
import AdminAuditLog from "@/components/admin/AdminAuditLog";
import AdminEmailLog from "@/components/admin/AdminEmailLog";
import MobileHeader from "@/components/MobileHeader";
import CustomerCombobox from "@/components/CustomerCombobox";
import { useIsMobile } from "@/hooks/use-mobile";
import BrandingTab from "@/pages/settings/BrandingTab";
import ExpenseTrackingTab from "@/pages/settings/ExpenseTrackingTab";


function BusinessProfileContent() {
  const { toast } = useToast();
  const { companyId } = useAuth();
  const queryClient = useQueryClient();
  const [about, setAbout] = useState("");
  const [policies, setPolicies] = useState("");
  const [services, setServices] = useState("");
  const [aboutOpen, setAboutOpen] = useState(false);
  const [policiesOpen, setPoliciesOpen] = useState(false);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [mainColor, setMainColor] = useState("#4CD2E4");
  const [accentColor, setAccentColor] = useState("#FACC28");
  const [logoPath, setLogoPath] = useState<string | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [socials, setSocials] = useState({
    facebook: "", instagram: "", x: "", yelp: "", angi: "", google: "",
  });
  const [saving, setSaving] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);

  // Load persisted business profile fields from company_settings.
  const { data: bpSettings } = useQuery({
    queryKey: ["company-settings-business-profile"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("about_text, policies_text, services_text, brand_main_color, brand_accent_color, logo_path, social_facebook, social_instagram, social_x, social_yelp, social_angi, social_google")
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 5,
  });

  useEffect(() => {
    if (!bpSettings || profileLoaded) return;
    const s = bpSettings;
    setAbout(s.about_text || "");
    setPolicies(s.policies_text || "");
    setServices(s.services_text || "");
    setMainColor(s.brand_main_color || "#4CD2E4");
    setAccentColor(s.brand_accent_color || "#FACC28");
    setLogoPath(s.logo_path || null);
    setSocials({
      facebook: s.social_facebook || "",
      instagram: s.social_instagram || "",
      x: s.social_x || "",
      yelp: s.social_yelp || "",
      angi: s.social_angi || "",
      google: s.social_google || "",
    });
    setProfileLoaded(true);
  }, [bpSettings, profileLoaded]);

  // Client Document Settings
  const [docSettingsOpen, setDocSettingsOpen] = useState(false);
  const [docTab, setDocTab] = useState("quotes");
  const [showQty, setShowQty] = useState(true);
  const [showUnitPrice, setShowUnitPrice] = useState(false);
  const [showTotalCost, setShowTotalCost] = useState(true);
  const [showTotalsFooter, setShowTotalsFooter] = useState(true);
  const [showSignatureLine, setShowSignatureLine] = useState(false);
  const [referAsEstimate, setReferAsEstimate] = useState(false);
  const [contractDisclaimer, setContractDisclaimer] = useState("");
  const [depositLanguage, setDepositLanguage] = useState("");
  const [jobSignatureLine, setJobSignatureLine] = useState(true);
  const [jobDisclaimer, setJobDisclaimer] = useState("");
  const [invShowQty, setInvShowQty] = useState(true);
  const [invShowUnitPrice, setInvShowUnitPrice] = useState(false);
  const [invShowTotalCost, setInvShowTotalCost] = useState(true);
  const [invReturnStub, setInvReturnStub] = useState(false);
  const [invLateStamp, setInvLateStamp] = useState(true);
  const [invAccountBalance, setInvAccountBalance] = useState(true);
  const [invPaidDate, setInvPaidDate] = useState(true);
  const [invDisclaimer, setInvDisclaimer] = useState("");
  const [headerLayout, setHeaderLayout] = useState("basic");
  const [headerStyle, setHeaderStyle] = useState("modern");
  const [logoSize, setLogoSize] = useState("small");
  const [themeColor, setThemeColor] = useState("default");
  const [footerFontSize, setFooterFontSize] = useState("9");
  const [showCompanyName, setShowCompanyName] = useState(true);
  const [showCompanyPhone, setShowCompanyPhone] = useState(true);
  const [showCompanyEmail, setShowCompanyEmail] = useState(true);
  const [showCompanyWebsite, setShowCompanyWebsite] = useState(true);
  const [showClientPhone, setShowClientPhone] = useState(false);
  const [docSettingsLoaded, setDocSettingsLoaded] = useState(false);

  // Load document settings from DB

  // Actually populate from query data using effect
  const { data: docSettings } = useQuery({
    queryKey: ["document-settings"],
    queryFn: async () => {
      // Per-tenant singleton keyed on company_id — RLS already picks the row.
      const { data, error } = await supabase.from("document_settings").select("*").single();
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 30,
  });

  useEffect(() => {
    if (!docSettings || docSettingsLoaded) return;
    setReferAsEstimate(docSettings.quote_refer_as_estimate);
    setShowQty(docSettings.quote_show_qty);
    setShowUnitPrice(docSettings.quote_show_unit_price);
    setShowTotalCost(docSettings.quote_show_total_cost);
    setShowTotalsFooter(docSettings.quote_show_totals_footer);
    setShowSignatureLine(docSettings.quote_show_signature_line);
    setContractDisclaimer(docSettings.quote_contract_disclaimer || "");
    setDepositLanguage(docSettings.quote_deposit_language || "");
    setJobSignatureLine(docSettings.job_show_signature_line);
    setJobDisclaimer(docSettings.job_contract_disclaimer || "");
    setInvShowQty(docSettings.invoice_show_qty);
    setInvShowUnitPrice(docSettings.invoice_show_unit_price);
    setInvShowTotalCost(docSettings.invoice_show_total_cost);
    setInvReturnStub(docSettings.invoice_return_stub);
    setInvLateStamp(docSettings.invoice_late_stamp);
    setInvAccountBalance(docSettings.invoice_show_account_balance);
    setInvPaidDate(docSettings.invoice_show_paid_date);
    setInvDisclaimer(docSettings.invoice_contract_disclaimer || "");
    setHeaderLayout(docSettings.style_header_layout);
    setHeaderStyle(docSettings.style_header_style);
    setLogoSize(docSettings.style_logo_size);
    setThemeColor(docSettings.style_theme_color);
    setFooterFontSize(docSettings.style_footer_font_size);
    setShowCompanyName(docSettings.style_show_company_name);
    setShowCompanyPhone(docSettings.style_show_company_phone);
    setShowCompanyEmail(docSettings.style_show_company_email);
    setShowCompanyWebsite(docSettings.style_show_company_website);
    setShowClientPhone(docSettings.style_show_client_phone);
    setDocSettingsLoaded(true);
  }, [docSettings, docSettingsLoaded]);

  const saveDocSettings = async () => {
    // Upsert on the tenant key so a missing singleton can't silently no-op.
    const { error } = await supabase.from("document_settings").upsert({
      quote_refer_as_estimate: referAsEstimate,
      quote_show_qty: showQty,
      quote_show_unit_price: showUnitPrice,
      quote_show_total_cost: showTotalCost,
      quote_show_totals_footer: showTotalsFooter,
      quote_show_signature_line: showSignatureLine,
      quote_contract_disclaimer: contractDisclaimer,
      quote_deposit_language: depositLanguage,
      job_show_signature_line: jobSignatureLine,
      job_contract_disclaimer: jobDisclaimer,
      invoice_show_qty: invShowQty,
      invoice_show_unit_price: invShowUnitPrice,
      invoice_show_total_cost: invShowTotalCost,
      invoice_return_stub: invReturnStub,
      invoice_late_stamp: invLateStamp,
      invoice_show_account_balance: invAccountBalance,
      invoice_show_paid_date: invPaidDate,
      invoice_contract_disclaimer: invDisclaimer,
      style_header_layout: headerLayout,
      style_header_style: headerStyle,
      style_logo_size: logoSize,
      style_theme_color: themeColor,
      style_footer_font_size: footerFontSize,
      style_show_company_name: showCompanyName,
      style_show_company_phone: showCompanyPhone,
      style_show_company_email: showCompanyEmail,
      style_show_company_website: showCompanyWebsite,
      style_show_client_phone: showClientPhone,
    }, { onConflict: "company_id" });
    if (error) {
      toast({ title: "Error saving", description: error.message, variant: "destructive" });
    } else {
      queryClient.invalidateQueries({ queryKey: ["document-settings"] });
      toast({ title: "Document settings saved" });
      setDocSettingsOpen(false);
    }
  };

  const handleSave = () => {
    void persistProfile();
  };

  const persistProfile = async () => {
    setSaving(true);
    const { error } = await supabase
      .from("company_settings")
      .upsert({
        about_text: about,
        policies_text: policies,
        services_text: services,
        brand_main_color: mainColor,
        brand_accent_color: accentColor,
        logo_path: logoPath,
        social_facebook: socials.facebook,
        social_instagram: socials.instagram,
        social_x: socials.x,
        social_yelp: socials.yelp,
        social_angi: socials.angi,
        social_google: socials.google,
        updated_at: new Date().toISOString(),
      }, { onConflict: "company_id" });
    setSaving(false);
    if (error) {
      toast({ title: "Error saving", description: error.message, variant: "destructive" });
    } else {
      queryClient.invalidateQueries({ queryKey: ["company-settings-business-profile"] });
      queryClient.invalidateQueries({ queryKey: ["company-settings"] });
      toast({ title: "Business profile updated" });
    }
  };

  const handleLogoUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadingLogo(true);
    try {
      // Storage is tenant-fenced: every object path must start with the company id.
      if (!companyId) throw new Error("Your account has no company assigned, so the logo could not be uploaded.");
      let toUpload: Blob = file;
      let ext = file.name.split(".").pop() || "png";
      if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
        try {
          const compressed = await compressImage(file);
          toUpload = compressed;
          ext = "jpg";
        } catch {
          /* fall back to original */
        }
      }
      const path = tenantPath(companyId, "company-branding", "logos", `logo-${Date.now()}.${ext}`);
      const { error: upErr } = await supabase.storage
        .from("company-branding")
        .upload(path, toUpload, { contentType: (toUpload as any).type || file.type, upsert: false });
      if (upErr) throw upErr;
      const newPath = `company-branding/${path}`;

      // Best-effort: remove the previous logo object so the bucket doesn't
      // accumulate orphans.
      if (logoPath && logoPath.startsWith("company-branding/")) {
        const prev = logoPath.slice("company-branding/".length);
        supabase.storage.from("company-branding").remove([prev]).catch(() => {});
      }

      const { error: updErr } = await supabase
        .from("company_settings")
        .upsert({ logo_path: newPath, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
      if (updErr) throw updErr;
      setLogoPath(newPath);
      queryClient.invalidateQueries({ queryKey: ["company-settings-business-profile"] });
      toast({ title: "Logo updated" });
    } catch (err: any) {
      toast({ title: "Logo upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploadingLogo(false);
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  };

  const handleLogoRemove = async () => {
    if (!logoPath) return;
    if (logoPath.startsWith("company-branding/")) {
      const p = logoPath.slice("company-branding/".length);
      supabase.storage.from("company-branding").remove([p]).catch(() => {});
    }
    const { error } = await supabase
      .from("company_settings")
      .upsert({ logo_path: null, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    setLogoPath(null);
    queryClient.invalidateQueries({ queryKey: ["company-settings-business-profile"] });
    toast({ title: "Logo removed" });
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Business profile</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Your Business profile brings together key information about your business – including your policies, services, brand assets, and social media accounts.
        </p>
      </div>

      {/* Essential Information */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Essential information</CardTitle>
          <CardDescription className="text-xs">
            This information helps AI tools work better for you, and helps inform client-facing features.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* About */}
          <div className="border border-border rounded-lg">
            <button onClick={() => setAboutOpen(!aboutOpen)} className="w-full flex items-center justify-between px-4 py-3 text-left">
              <div>
                <p className="text-sm font-semibold text-foreground">About</p>
                <p className="text-xs text-muted-foreground">Tell the story of your business – who you are, what you do, and what sets you apart.</p>
              </div>
              <span className="text-muted-foreground text-lg">{aboutOpen ? "▾" : "›"}</span>
            </button>
            {aboutOpen && (
              <div className="px-4 pb-4">
                <textarea value={about} onChange={(e) => setAbout(e.target.value)} rows={4} placeholder="Describe your business..." className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              </div>
            )}
          </div>

          {/* Policies */}
          <div className="border border-border rounded-lg">
            <button onClick={() => setPoliciesOpen(!policiesOpen)} className="w-full flex items-center justify-between px-4 py-3 text-left">
              <div>
                <p className="text-sm font-semibold text-foreground">Policies</p>
                <p className="text-xs text-muted-foreground">Outline your key policies on scheduling, cancellations, payments, safety, and more.</p>
              </div>
              <span className="text-muted-foreground text-lg">{policiesOpen ? "▾" : "›"}</span>
            </button>
            {policiesOpen && (
              <div className="px-4 pb-4">
                <textarea value={policies} onChange={(e) => setPolicies(e.target.value)} rows={4} placeholder="Your policies..." className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              </div>
            )}
          </div>

          {/* Services */}
          <div className="border border-border rounded-lg">
            <button onClick={() => setServicesOpen(!servicesOpen)} className="w-full flex items-center justify-between px-4 py-3 text-left">
              <div>
                <p className="text-sm font-semibold text-foreground">Services</p>
                <p className="text-xs text-muted-foreground">Any additional details regarding the services your provide that may not be covered elsewhere.</p>
              </div>
              <span className="text-muted-foreground text-lg">{servicesOpen ? "▾" : "›"}</span>
            </button>
            {servicesOpen && (
              <div className="px-4 pb-4">
                <textarea value={services} onChange={(e) => setServices(e.target.value)} rows={4} placeholder="Your services..." className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                // Reset the essential-info fields to the persisted values.
                const s = (bpSettings as any) || {};
                setAbout(s.about_text || "");
                setPolicies(s.policies_text || "");
                setServices(s.services_text || "");
              }}
            >
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </div>
        </CardContent>
      </Card>

      {/* Legal Information */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Legal information</CardTitle>
          <CardDescription className="text-xs">
            This information appears on client-facing surfaces like your website, campaigns, and request and booking forms.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between py-2">
            <div>
              <p className="text-sm font-semibold text-foreground">Terms and Conditions</p>
              <p className="text-xs text-muted-foreground">Add a link to your terms and conditions.</p>
            </div>
            <a href="/terms" target="_blank" className="text-sm text-primary font-medium hover:underline">Edit</a>
          </div>
          <Separator />
          <div className="flex items-center justify-between py-2">
            <div>
              <p className="text-sm font-semibold text-foreground">Privacy Policy</p>
              <p className="text-xs text-muted-foreground">Add a link to your privacy policy.</p>
            </div>
            <a href="/privacy" target="_blank" className="text-sm text-primary font-medium hover:underline">Edit</a>
          </div>
        </CardContent>
      </Card>

      {/* Brand Assets */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Brand assets</CardTitle>
          <CardDescription className="text-xs">
            Your company branding is shown in Client Hub, email messages, and on all PDFs.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Brand Colors */}
            <div className="border border-border rounded-lg p-4 space-y-3">
              <h4 className="text-sm font-semibold text-foreground">Brand Colors</h4>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <input type="color" value={mainColor} onChange={(e) => setMainColor(e.target.value)} className="h-8 w-8 rounded border-0 cursor-pointer" />
                  <div>
                    <p className="text-xs text-muted-foreground">Main brand color</p>
                    <p className="text-xs font-mono text-foreground">{mainColor.toUpperCase()}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input type="color" value={accentColor} onChange={(e) => setAccentColor(e.target.value)} className="h-8 w-8 rounded border-0 cursor-pointer" />
                  <div>
                    <p className="text-xs text-muted-foreground">Accent color</p>
                    <p className="text-xs font-mono text-foreground">{accentColor.toUpperCase()}</p>
                  </div>
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
            </div>

            {/* Logo */}
            <div className="border border-border rounded-lg p-4 space-y-3 flex flex-col items-center">
              <h4 className="text-sm font-semibold text-foreground self-start">Logo</h4>
              <div className="flex-1 flex items-center justify-center py-4">
                {logoPath ? (
                  <StorageImage
                    storedPath={logoPath}
                    alt="Company logo"
                    className="w-24 h-24 rounded-lg object-contain bg-muted"
                  />
                ) : (
                  <div className="w-24 h-24 rounded-lg bg-muted flex items-center justify-center text-muted-foreground text-xs">
                    No logo
                  </div>
                )}
              </div>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => handleLogoUpload(e.target.files?.[0])}
              />
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={uploadingLogo} onClick={() => logoInputRef.current?.click()}>
                  {uploadingLogo ? "Uploading…" : logoPath ? "Replace" : "Upload"}
                </Button>
                {logoPath && (
                  <Button variant="outline" size="sm" onClick={handleLogoRemove}>Remove</Button>
                )}
              </div>
            </div>

            {/* Client Document Settings */}
            <div className="border border-border rounded-lg p-4 space-y-3">
              <h4 className="text-sm font-semibold text-foreground">Client Document Settings</h4>
              <div className="flex-1 flex items-center justify-center py-4">
                <div className="w-28 h-36 rounded-lg bg-muted/60 border border-border flex flex-col items-center justify-center gap-2">
                  <span className="text-xs text-muted-foreground">preview</span>
                  <Button size="sm" variant="default" onClick={() => setDocSettingsOpen(true)}>Open</Button>
                </div>
              </div>
              <Button variant="outline" size="sm" className="w-full" onClick={() => setDocSettingsOpen(true)}>Edit Settings</Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Social Networks */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Social networks</CardTitle>
          <CardDescription className="text-xs">
            Social network icons will appear on emails and Client Hub.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { key: "facebook", label: "Facebook page URL", icon: "f", placeholder: "https://www.facebook.com/..." },
              { key: "x", label: "X account URL", icon: "𝕏", placeholder: "https://x.com/..." },
              { key: "instagram", label: "Instagram account URL", icon: "📷", placeholder: "https://www.instagram.com/..." },
              { key: "yelp", label: "Yelp URL", icon: "★", placeholder: "https://www.yelp.com/..." },
              { key: "angi", label: "Angi profile URL", icon: "A", placeholder: "https://www.angi.com/..." },
              { key: "google", label: "Google business profile URL", icon: "G", placeholder: "https://g.page/..." },
            ].map((s) => (
              <div key={s.key} className="flex items-center gap-2 border border-border rounded-lg px-3 py-2">
                <span className="text-base w-5 text-center text-muted-foreground">{s.icon}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] text-muted-foreground">{s.label}</p>
                  <Input
                    value={(socials as any)[s.key]}
                    onChange={(e) => setSocials({ ...socials, [s.key]: e.target.value })}
                    placeholder={s.placeholder}
                    className="h-7 border-0 p-0 text-xs shadow-none focus-visible:ring-0"
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="flex justify-end pt-2">
            <Button size="sm" onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </div>
        </CardContent>
      </Card>

      {/* Client Document Settings Dialog */}
      <Dialog open={docSettingsOpen} onOpenChange={setDocSettingsOpen}>
        <DialogContent className="sm:max-w-[700px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">Client Document Settings</DialogTitle>
          </DialogHeader>

          <Tabs value={docTab} onValueChange={setDocTab}>
            <TabsList className="w-full justify-start bg-transparent border-b border-border rounded-none h-auto p-0 gap-0">
              {["quotes", "jobs", "invoices", "style"].map((t) => (
                <TabsTrigger
                  key={t}
                  value={t}
                  className="capitalize rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none px-4 pb-2 pt-1"
                >
                  {t}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="quotes" className="space-y-5 pt-4">
              <div className="flex items-center gap-2">
                <Checkbox id="refer-estimate" checked={referAsEstimate} onCheckedChange={(v) => setReferAsEstimate(!!v)} />
                <Label htmlFor="refer-estimate" className="text-sm cursor-pointer">Refer to 'Quote' as 'Estimate'</Label>
              </div>

              <p className="text-xs text-muted-foreground">
                Don't forget to update your quote emails and text message templates and the contract/disclaimer below.
              </p>

              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Checkbox id="show-qty" checked={showQty} onCheckedChange={(v) => setShowQty(!!v)} />
                  <Label htmlFor="show-qty" className="text-sm cursor-pointer">Show QTY on line items</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="show-unit" checked={showUnitPrice} onCheckedChange={(v) => setShowUnitPrice(!!v)} />
                  <Label htmlFor="show-unit" className="text-sm cursor-pointer">Show unit price on line items</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="show-total" checked={showTotalCost} onCheckedChange={(v) => setShowTotalCost(!!v)} />
                  <Label htmlFor="show-total" className="text-sm cursor-pointer">Show total cost per line items</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="show-footer" checked={showTotalsFooter} onCheckedChange={(v) => setShowTotalsFooter(!!v)} />
                  <Label htmlFor="show-footer" className="text-sm cursor-pointer">Show totals & tax in footer</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="show-sig" checked={showSignatureLine} onCheckedChange={(v) => setShowSignatureLine(!!v)} />
                  <Label htmlFor="show-sig" className="text-sm cursor-pointer">Show client signature line</Label>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Contract/Disclaimer</Label>
                <Textarea
                  value={contractDisclaimer}
                  onChange={(e) => setContractDisclaimer(e.target.value)}
                  rows={3}
                  className="text-sm"
                />
                <p className="text-xs text-muted-foreground">Appears at the bottom of every Quote</p>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Deposit Language</Label>
                <Textarea
                  value={depositLanguage}
                  onChange={(e) => setDepositLanguage(e.target.value)}
                  rows={2}
                  className="text-sm"
                />
                <p className="text-xs text-muted-foreground">Appears when deposit requested</p>
              </div>

              <button
                type="button"
                onClick={() => setDepositLanguage("A deposit is required to begin work. The remaining balance is due upon completion.")}
                className="text-sm text-primary hover:underline"
              >
                Reset to default message
              </button>

              <div>
                <Button variant="outline" size="sm" onClick={() => setDocTab("style")}>
                  <Plus className="h-3.5 w-3.5 mr-1.5" /> Select fields to display
                </Button>
                <p className="text-xs text-muted-foreground mt-1">Selected fields will display on the quote and will also show up in Client Hub</p>
              </div>
            </TabsContent>

            <TabsContent value="jobs" className="space-y-5 pt-4">

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Contract/Disclaimer</Label>
                <Textarea
                  value={jobDisclaimer}
                  onChange={(e) => setJobDisclaimer(e.target.value)}
                  rows={3}
                  className="text-sm"
                />
                <p className="text-xs text-muted-foreground">Appears at the bottom of every Job</p>
              </div>

              <div>
                <Button variant="outline" size="sm" onClick={() => setDocTab("style")}>
                  <Plus className="h-3.5 w-3.5 mr-1.5" /> Select fields to display
                </Button>
                <p className="text-xs text-muted-foreground mt-1">Selected fields will display on the job and will also show up in Client Hub</p>
              </div>
            </TabsContent>

            <TabsContent value="invoices" className="space-y-5 pt-4">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Checkbox id="inv-qty" checked={invShowQty} onCheckedChange={(v) => setInvShowQty(!!v)} />
                  <Label htmlFor="inv-qty" className="text-sm cursor-pointer">Show QTY on line items</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="inv-unit" checked={invShowUnitPrice} onCheckedChange={(v) => setInvShowUnitPrice(!!v)} />
                  <Label htmlFor="inv-unit" className="text-sm cursor-pointer">Show unit price on line items</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="inv-total" checked={invShowTotalCost} onCheckedChange={(v) => setInvShowTotalCost(!!v)} />
                  <Label htmlFor="inv-total" className="text-sm cursor-pointer">Show total cost on line items</Label>
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <Checkbox id="inv-stub" checked={invReturnStub} onCheckedChange={(v) => setInvReturnStub(!!v)} />
                    <Label htmlFor="inv-stub" className="text-sm cursor-pointer">Include return payment stub</Label>
                  </div>
                  <p className="text-xs text-muted-foreground ml-6 mt-0.5">Adds a tear off payment return stub at the bottom of your Unpaid Invoices. NOTE: The return stub is formatted to fit #8 Envelopes.</p>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="inv-late" checked={invLateStamp} onCheckedChange={(v) => setInvLateStamp(!!v)} />
                  <Label htmlFor="inv-late" className="text-sm cursor-pointer">Show late stamp if overdue</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="inv-balance" checked={invAccountBalance} onCheckedChange={(v) => setInvAccountBalance(!!v)} />
                  <Label htmlFor="inv-balance" className="text-sm cursor-pointer">Show account balance</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="inv-paid" checked={invPaidDate} onCheckedChange={(v) => setInvPaidDate(!!v)} />
                  <Label htmlFor="inv-paid" className="text-sm cursor-pointer">Show paid date</Label>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Contract/Disclaimer</Label>
                <Textarea
                  value={invDisclaimer}
                  onChange={(e) => setInvDisclaimer(e.target.value)}
                  rows={3}
                  className="text-sm"
                />
                <p className="text-xs text-muted-foreground">Appears at the bottom of every Invoice</p>
              </div>

              <div>
                <Button variant="outline" size="sm" onClick={() => setDocTab("style")}>
                  <Plus className="h-3.5 w-3.5 mr-1.5" /> Select fields to display
                </Button>
                <p className="text-xs text-muted-foreground mt-1">Selected fields will display on the invoice and will also show up in Client Hub</p>
              </div>
            </TabsContent>

            <TabsContent value="style" className="space-y-5 pt-4">
              <div className="space-y-4">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Header Layout</Label>
                  <Select value={headerLayout} onValueChange={setHeaderLayout}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="basic">Basic</SelectItem>
                      <SelectItem value="classic">Classic</SelectItem>
                      <SelectItem value="modern">Modern</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Header Style</Label>
                  <Select value={headerStyle} onValueChange={setHeaderStyle}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="modern">Modern</SelectItem>
                      <SelectItem value="classic">Classic</SelectItem>
                      <SelectItem value="minimal">Minimal</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Logo Size</Label>
                  <Select value={logoSize} onValueChange={setLogoSize}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="small">Small</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="large">Large</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Theme Color</Label>
                  <Select value={themeColor} onValueChange={setThemeColor}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Default</SelectItem>
                      <SelectItem value="navy">Navy</SelectItem>
                      <SelectItem value="green">Green</SelectItem>
                      <SelectItem value="red">Red</SelectItem>
                      <SelectItem value="black">Black</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Footer Font Size</Label>
                  <Select value={footerFontSize} onValueChange={setFooterFontSize}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["7", "8", "9", "10", "11", "12"].map((s) => (
                        <SelectItem key={s} value={s}>{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Checkbox id="style-name" checked={showCompanyName} onCheckedChange={(v) => setShowCompanyName(!!v)} />
                  <Label htmlFor="style-name" className="text-sm cursor-pointer">Show company name</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="style-phone" checked={showCompanyPhone} onCheckedChange={(v) => setShowCompanyPhone(!!v)} />
                  <Label htmlFor="style-phone" className="text-sm cursor-pointer">Show company phone</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="style-email" checked={showCompanyEmail} onCheckedChange={(v) => setShowCompanyEmail(!!v)} />
                  <Label htmlFor="style-email" className="text-sm cursor-pointer">Show company email</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="style-web" checked={showCompanyWebsite} onCheckedChange={(v) => setShowCompanyWebsite(!!v)} />
                  <Label htmlFor="style-web" className="text-sm cursor-pointer">Show company website</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="style-client-phone" checked={showClientPhone} onCheckedChange={(v) => setShowClientPhone(!!v)} />
                  <Label htmlFor="style-client-phone" className="text-sm cursor-pointer">Show client phone</Label>
                </div>
              </div>
            </TabsContent>
          </Tabs>

          <DialogFooter className="flex-row gap-2 sm:justify-between pt-4 border-t border-border">
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDocSettingsOpen(false)}>Cancel</Button>
              <Button onClick={saveDocSettings}>Save Changes</Button>
            </div>
            {/* The iOS app ignores window.print(), so say so there (XC-28). */}
            <Button variant="outline" onClick={() => { if (printCurrentPage() === "unavailable") toast(PRINT_UNAVAILABLE_TOAST); }}>Preview PDF</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default BusinessProfileContent;
