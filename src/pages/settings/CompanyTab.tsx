import { useEffect, useState, useMemo, useRef } from "react";
import PhoneInput from "@/components/PhoneInput";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { StorageImage } from "@/components/StorageImage";
import { compressImage } from "@/lib/image-compress";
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


function CompanySettingsContent() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { companyId } = useAuth();
  const [companyName, setCompanyName] = useState("");
  const [phone, setPhone] = useState("");
  const [website, setWebsite] = useState("");
  const [email, setEmail] = useState("");
  const [street1, setStreet1] = useState("");
  const [street2, setStreet2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [zip, setZip] = useState("");
  const [country, setCountry] = useState("United States");
  const [showBusinessHours, setShowBusinessHours] = useState(true);
  const [flagMissingPhotos, setFlagMissingPhotos] = useState(false);
  /** Hex, or "" for the product default. */
  const [sidebarColor, setSidebarColor] = useState("");
  const [taxName, setTaxName] = useState("Sales Tax");
  const [taxId, setTaxId] = useState("");
  const [taxIdSecondary, setTaxIdSecondary] = useState("");
  const [taxDescription, setTaxDescription] = useState("");
  const [taxRate, setTaxRate] = useState("0");
  // cc_surcharge_pct is NOT NULL DEFAULT 0. The schema default is the only
  // value safe to hold before the tenant's real rate has been read back: a
  // non-zero seed here is a fee nobody configured, one Save away from persisting.
  const [ccSurchargePct, setCcSurchargePct] = useState("0");
  const [timezone, setTimezone] = useState("America/New_York");
  // False until the stored timezone has actually been read back, so a failed
  // read can't push the default over the tenant's real value on the next save.
  const [timezoneLoaded, setTimezoneLoaded] = useState(false);
  const [dateFormat, setDateFormat] = useState("MM/DD/YYYY");
  const [timeFormat, setTimeFormat] = useState("12h");
  const [firstDay, setFirstDay] = useState("sunday");
  const [saving, setSaving] = useState(false);
  // Load failure guard: never save defaults over a record we couldn't read.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [businessHours, setBusinessHours] = useState([
    { day: "Sunday", open: "", close: "", closed: true },
    { day: "Monday", open: "9:00 AM", close: "5:00 PM", closed: false },
    { day: "Tuesday", open: "9:00 AM", close: "5:00 PM", closed: false },
    { day: "Wednesday", open: "9:00 AM", close: "5:00 PM", closed: false },
    { day: "Thursday", open: "9:00 AM", close: "5:00 PM", closed: false },
    { day: "Friday", open: "9:00 AM", close: "5:00 PM", closed: false },
    { day: "Saturday", open: "", close: "", closed: true },
  ]);

  useEffect(() => {
    // company_settings is a per-tenant singleton keyed on company_id, so RLS
    // already narrows the read to exactly one row.
    supabase.from("company_settings").select("*").maybeSingle().then(({ data, error }) => {
      // If the load fails, keep Save disabled: upserting the blank defaults
      // would silently overwrite the real company record.
      if (error) {
        setLoadError(error.message);
      } else if (!data) {
        // maybeSingle() returns data:null WITH error:null when no row matches
        // or RLS filtered it out, so testing `error` alone left Save ENABLED
        // over a record this form had never read. create_company() inserts this
        // per-tenant singleton at provisioning time, so "no row" never means
        // "new tenant" — it means this session cannot see its own settings, and
        // the upsert below would INSERT the form's defaults as if they were
        // configured. A settings form must not be saveable until it knows what
        // it is about to overwrite.
        setLoadError("no company settings row was returned");
      } else {
        setCompanyName(data.company_name || "");
        setPhone(data.phone || "");
        setWebsite(data.website || "");
        setEmail(data.email || "");
        setStreet1(data.street1 || "");
        setStreet2(data.street2 || "");
        setCity(data.city || "");
        setState(data.state || "");
        setZip(data.zip || "");
        setCountry(data.country || "United States");
        setTaxName(data.tax_name || "Sales Tax");
        setTaxId(data.tax_id || "");
        setTaxIdSecondary(data.tax_id_secondary || "");
        setTaxDescription(data.tax_description || "");
        setTaxRate(String(data.tax_rate || 0));
        setCcSurchargePct(String(data.cc_surcharge_pct ?? 0));
        setDateFormat(data.date_format || "MM/DD/YYYY");
        setTimeFormat(data.time_format || "12h");
        setFirstDay(data.first_day || "sunday");
        setShowBusinessHours(data.show_business_hours ?? true);
        setFlagMissingPhotos(data.flag_missing_photos ?? false);
        setSidebarColor(data.sidebar_color ?? "");
        if (data.business_hours) setBusinessHours(data.business_hours as any);
      }
      setLoaded(true);
    });
  }, []);

  // The tenant's timezone lives on `companies`, not on company_settings.
  useEffect(() => {
    if (!companyId) return;
    supabase
      .from("companies")
      .select("timezone")
      .eq("id", companyId)
      .maybeSingle()
      .then(({ data, error }) => {
        // Save writes this state straight back to companies.timezone. A failed
        // read left the field on its America/New_York default, so the next Save
        // overwrote whatever the tenant had actually chosen. Track the failure
        // and leave the timezone out of the write instead.
        // `!data` is the same failed read wearing a different hat: maybeSingle()
        // hands back data:null WITH error:null when RLS filters the row out, and
        // this select is keyed on the caller's own companyId, so a miss is never
        // "no such tenant". companies.timezone is NOT NULL DEFAULT
        // 'America/New_York' -- exactly the value this field is sitting on -- so
        // treating a filtered read as loaded would push that default over a tenant
        // that had actually chosen America/Los_Angeles.
        if (error || !data) {
          console.error("Couldn't read the company timezone", error ?? "no companies row was returned");
          setTimezoneLoaded(false);
          return;
        }
        if (data.timezone) setTimezone(data.timezone);
        setTimezoneLoaded(true);
      });
  }, [companyId]);

  const handleSave = async () => {
    setSaving(true);
    // company_id defaults to the caller's tenant and is the singleton's key.
    const { error } = await supabase.from("company_settings").upsert({
      company_name: companyName,
      phone, email, website, street1, street2, city, state, zip, country,
      tax_name: taxName, tax_id: taxId, tax_rate: parseFloat(taxRate) || 0,
      tax_id_secondary: taxIdSecondary,
      tax_description: taxDescription,
      cc_surcharge_pct: parseFloat(ccSurchargePct) || 0,
      date_format: dateFormat, time_format: timeFormat, first_day: firstDay,
      show_business_hours: showBusinessHours,
      flag_missing_photos: flagMissingPhotos,
      // "" means "use the product default"; the column's check only allows a
      // six-digit hex or null, so blank must become null rather than "".
      sidebar_color: /^#[0-9a-f]{6}$/i.test(sidebarColor) ? sidebarColor : null,
      business_hours: businessHours,
      updated_at: new Date().toISOString(),
    }, { onConflict: "company_id" });
    const tzError = companyId && timezoneLoaded
      ? (await supabase.from("companies").update({ timezone }).eq("id", companyId)).error
      : null;
    setSaving(false);
    if (error || tzError) {
      toast({ title: "Error saving settings", description: (error ?? tzError)!.message, variant: "destructive" });
    } else {
      queryClient.invalidateQueries({ queryKey: ["company-settings"] });
      queryClient.invalidateQueries({ queryKey: ["company", companyId] });
      // The rail reads its colour through its own query; without this it kept
      // the old colour for up to five minutes after Save.
      queryClient.invalidateQueries({ queryKey: ["sidebar-brand"] });
      toast({ title: "Settings updated" });
    }
  };

  if (!loaded) return <div className="flex justify-center py-12"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-foreground">Company settings</h2>

      {/* Company Details */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Company details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Company name</Label>
            <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Phone number</Label>
            <PhoneInput value={phone} onChange={setPhone} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Website URL</Label>
            <Input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Email address</Label>
            <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@company.com" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Street 1</Label>
            <Input value={street1} onChange={(e) => setStreet1(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Street 2</Label>
            <Input value={street2} onChange={(e) => setStreet2(e.target.value)} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">City</Label>
              <Input value={city} onChange={(e) => setCity(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">State</Label>
              <Input value={state} onChange={(e) => setState(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Country</Label>
              <Select value={country} onValueChange={setCountry}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="United States">United States</SelectItem>
                  <SelectItem value="Canada">Canada</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Business Hours */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Business hours</CardTitle>
          <CardDescription className="text-xs">
            Business hours set your default availability for online booking, team members, and request forms.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {businessHours.map((h, i) => (
            <div key={h.day} className="flex items-center gap-4 text-sm">
              <span className="w-24 text-muted-foreground">{h.day}</span>
              {h.closed ? (
                <span className="text-muted-foreground">Closed</span>
              ) : (
                <span className="text-foreground">{h.open} – {h.close}</span>
              )}
            </div>
          ))}
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">Show business hours</Label>
              <p className="text-xs text-muted-foreground">Display your business hours on client hub.</p>
            </div>
            <Switch checked={showBusinessHours} onCheckedChange={setShowBusinessHours} />
          </div>
        </CardContent>
      </Card>

      {/* Tax Settings */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Tax settings</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Tax ID name (EIN)</Label>
              <Input value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="Tax ID number" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Tax ID number</Label>
              <Input value={taxIdSecondary} onChange={(e) => setTaxIdSecondary(e.target.value)} placeholder="Tax ID number" />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Tax ID name and number will appear on invoices.</p>
          <Separator />
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Label className="text-sm font-medium">Default</Label>
            </div>
            <div className="flex items-center gap-3 rounded-lg border border-border p-3">
              <input type="radio" checked readOnly className="accent-primary" />
              <div className="grid grid-cols-4 gap-3 flex-1">
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Tax name</p>
                  <Input value={taxName} onChange={(e) => setTaxName(e.target.value)} className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Tax rate (%)</p>
                  <Input value={taxRate} onChange={(e) => setTaxRate(e.target.value)} className="h-8 text-sm" />
                </div>
                <div className="space-y-1 col-span-2">
                  <p className="text-xs text-muted-foreground">Internal tax description</p>
                  <Input value={taxDescription} onChange={(e) => setTaxDescription(e.target.value)} placeholder="Description" className="h-8 text-sm" />
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Payment processing */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Payment processing</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5 max-w-xs">
            <Label className="text-xs text-muted-foreground">Credit card surcharge (%)</Label>
            <Input
              type="number"
              step="0.01"
              min="0"
              max="10"
              value={ccSurchargePct}
              onChange={(e) => setCcSurchargePct(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Added as a separate line item on card payments. ACH stays fee-free.
              Applies to client portal invoices, autopay, subscriptions, and quote deposits.
              Set to 0 to disable.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Regional Settings */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Regional settings</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Timezone</Label>
            <Select value={timezone} onValueChange={setTimezone}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="America/New_York">(GMT-05:00) America/New_York</SelectItem>
                <SelectItem value="America/Chicago">(GMT-06:00) America/Chicago</SelectItem>
                <SelectItem value="America/Denver">(GMT-07:00) America/Denver</SelectItem>
                <SelectItem value="America/Phoenix">(GMT-07:00) America/Phoenix</SelectItem>
                <SelectItem value="America/Los_Angeles">(GMT-08:00) America/Los_Angeles</SelectItem>
                <SelectItem value="America/Anchorage">(GMT-09:00) America/Anchorage</SelectItem>
                <SelectItem value="Pacific/Honolulu">(GMT-10:00) Pacific/Honolulu</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Date format</Label>
            <Select value={dateFormat} onValueChange={setDateFormat}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="MM/DD/YYYY">Jan 31, 2026</SelectItem>
                <SelectItem value="DD/MM/YYYY">31 Jan 2026</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Time format</Label>
            <Select value={timeFormat} onValueChange={setTimeFormat}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="12h">12 Hour (1:00 PM)</SelectItem>
                <SelectItem value="24h">24 Hour (13:00)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">First day of the week</Label>
            <Select value={firstDay} onValueChange={setFirstDay}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="sunday">Sunday</SelectItem>
                <SelectItem value="monday">Monday</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Operations */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Operations</CardTitle>
          <CardDescription>How the office sees the day on the Home screen.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label className="text-sm font-medium">Flag stops with no photos</Label>
              <p className="text-xs text-muted-foreground">
                Count finished stops that have no photo attached, and mark them on each tech's day.
                Off by default; turn it on if a photo at every stop is your policy.
              </p>
            </div>
            <Switch checked={flagMissingPhotos} onCheckedChange={setFlagMissingPhotos} />
          </div>
        </CardContent>
      </Card>

      {/* Appearance */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Appearance</CardTitle>
          <CardDescription>The colour of the left-hand rail your team sees on every screen.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <Label className="text-sm font-medium">Sidebar colour</Label>
              <p className="text-xs text-muted-foreground">
                Leave blank for the OnePolerApp default, a pastel sunshine (#FFF5C7).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Pick a sidebar colour"
                value={/^#[0-9a-f]{6}$/i.test(sidebarColor) ? sidebarColor : "#FFF5C7"}
                onChange={(e) => setSidebarColor(e.target.value.toUpperCase())}
                className="h-9 w-12 cursor-pointer rounded-md border border-input bg-card p-1"
              />
              <Input
                value={sidebarColor}
                onChange={(e) => setSidebarColor(e.target.value.trim())}
                placeholder="#FFF5C7"
                maxLength={7}
                className="w-28 font-mono uppercase"
                aria-label="Sidebar colour hex"
              />
              {sidebarColor && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setSidebarColor("")}>
                  Reset
                </Button>
              )}
            </div>
          </div>
          {sidebarColor && !/^#[0-9a-f]{6}$/i.test(sidebarColor) && (
            <p className="text-xs text-destructive">Use a six-digit hex colour like #FFF5C7. Anything else is ignored on save.</p>
          )}
        </CardContent>
      </Card>

      <div className="flex justify-end">
        {loadError && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            Couldn't load your current company settings ({loadError}). Saving is disabled so your real data isn't overwritten with blanks — reload the page to retry.
          </div>
        )}
        <Button onClick={handleSave} disabled={saving || !!loadError}>
          {saving ? "Updating..." : "Update Settings"}
        </Button>
      </div>
    </div>
  );
}

export default CompanySettingsContent;
