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


function WebhookIntegrationCard() {
  const { toast } = useToast();
  const webhookUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/lead-intake`;
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(webhookUrl);
    setCopied(true);
    toast({ title: "Copied!", description: "Webhook URL copied to clipboard." });
    setTimeout(() => setCopied(false), 2000);
  };

  const examplePayload = JSON.stringify({
    name: "Jane Doe",
    email: "jane@example.com",
    phone: "555-123-4567",
    source: "google",
    notes: "Interested in weekly pool service",
  }, null, 2);

  return (
    <Card className="border-border">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/20">
            <Plug className="h-5 w-5 text-accent-foreground" />
          </div>
          <div>
            <CardTitle className="text-sm font-bold">Universal Lead Webhook</CardTitle>
            <CardDescription className="text-xs">Receive leads from Zapier, n8n, WordPress, Google Ads, Meta Ads & more</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label className="text-xs font-medium text-muted-foreground mb-1 block">Webhook URL</Label>
          <div className="flex gap-2">
            <Input value={webhookUrl} readOnly className="font-mono text-xs bg-muted" />
            <Button variant="outline" size="sm" onClick={handleCopy} className="shrink-0">
              {copied ? <CheckCircle2 className="h-4 w-4 text-[hsl(var(--success))]" /> : <Link2 className="h-4 w-4" />}
            </Button>
          </div>
        </div>
        <div>
          <Label className="text-xs font-medium text-muted-foreground mb-1 block">Example JSON Payload</Label>
          <pre className="rounded-lg border border-border bg-muted p-3 text-xs overflow-x-auto font-mono text-muted-foreground">{examplePayload}</pre>
        </div>
        <div className="rounded-lg border border-border bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">
            <strong className="text-foreground">Supported fields:</strong> name, first_name, last_name, email, phone, address, city, state, zip, notes, source (google/facebook/website/organic/call), campaign_name, form_name, utm_source, utm_medium, utm_campaign
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          Send a <code className="text-foreground bg-muted px-1 rounded">POST</code> request with JSON body. Duplicate leads (same email/phone) are automatically merged.
        </p>
      </CardContent>
    </Card>
  );
}

function GoogleAdsWebhookCard() {
  const { toast } = useToast();
  const [webhookUrl, setWebhookUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    // Per-tenant singleton keyed on company_id — RLS already picks the row.
    supabase.from("company_settings").select("google_ads_webhook_url").maybeSingle().then(({ data, error }) => {
      // `loaded` is what enables Save, and Save writes `webhookUrl || null`. A
      // failed read used to leave the field blank AND enable the button, so one
      // click erased a webhook that was configured and working. Stay disabled
      // until we've actually seen the stored value.
      if (error) {
        console.error("Couldn't read the Google Ads webhook setting", error);
        toast({ title: "Couldn't load integration settings", description: `${error.message} — reload before saving.`, variant: "destructive" });
        return;
      }
      if (data?.google_ads_webhook_url) setWebhookUrl(data.google_ads_webhook_url);
      setLoaded(true);
    });
  }, []);

  const handleSave = async () => {
    setSaving(true);
    const { error } = await supabase.from("company_settings").upsert({
      google_ads_webhook_url: webhookUrl || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "company_id" });
    setSaving(false);
    if (error) toast({ title: "Error", description: error.message, variant: "destructive" });
    else toast({ title: "Webhook saved", description: "Google Ads conversion webhook URL updated." });
  };

  return (
    <Card className="border-border">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10">
            <CircleDot className="h-5 w-5 text-blue-500" />
          </div>
          <div>
            <CardTitle className="text-sm font-bold">Google Ads Conversions</CardTitle>
            <CardDescription className="text-xs">Fire conversion events via Zapier/n8n when leads reach "Invoice Sent"</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label className="text-xs font-medium text-muted-foreground mb-1 block">Zapier / n8n Webhook URL</Label>
          <Input
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://hooks.zapier.com/hooks/catch/..."
            className="font-mono text-xs"
          />
        </div>
        <div className="rounded-lg border border-border bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">
            <strong className="text-foreground">How it works:</strong> When a lead is moved to "Invoice Sent" in the pipeline, this webhook fires with the lead's name, email, phone, source, and conversion value. Connect it to Zapier's Google Ads integration to push offline conversions.
          </p>
        </div>
        <div>
          <Label className="text-xs font-medium text-muted-foreground mb-1 block">Example payload</Label>
          <pre className="rounded-lg border border-border bg-muted p-3 text-xs overflow-x-auto font-mono text-muted-foreground">{JSON.stringify({
            event: "lead_invoice_sent",
            lead_name: "Jane Doe",
            email: "jane@example.com",
            phone: "555-123-4567",
            lead_source: "google",
            utm_source: "google",
            utm_medium: "cpc",
            utm_campaign: "pool_cleaning",
            conversion_value: 0,
            timestamp: "2026-03-31T12:00:00Z",
          }, null, 2)}</pre>
        </div>
        <Button onClick={handleSave} disabled={saving || !loaded} size="sm" className="w-full">
          <Save className="mr-2 h-4 w-4" /> {saving ? "Saving..." : "Save Webhook URL"}
        </Button>
      </CardContent>
    </Card>
  );
}

function IntegrationsContent() {
  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-foreground">Integrations</h2>

      {/* Universal Lead Intake Webhook */}
      <WebhookIntegrationCard />

      {/* Google Ads Conversion Webhook */}
      <GoogleAdsWebhookCard />
    </div>
  );
}

export default IntegrationsContent;
