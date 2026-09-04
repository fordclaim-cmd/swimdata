import { useEffect, useState, useMemo, useRef } from "react";
import PhoneInput from "@/components/PhoneInput";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { openExternal } from "@/lib/open-external";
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


function ClientHubPreviewContent() {
  const { toast } = useToast();
  const [customerId, setCustomerId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [portalUrl, setPortalUrl] = useState<string>("");

  const { data: customers = [] } = useQuery({
    queryKey: ["customers-portal-preview"],
    queryFn: async () => {
      const { data, error: customersError } = await supabase
        .from("customers")
        .select("id, name, email, phone")
        .order("name", { ascending: true })
        .limit(1000);
      if (customersError) throw customersError;
      return data || [];
    },
  });

  const openPreview = async () => {
    if (!customerId) return;
    setLoading(true);
    setPortalUrl("");
    try {
      // Reuse existing token or mint a new one. A discarded error here looked
      // exactly like "no token yet", so the upsert below replaced a token that
      // was already live — breaking every hub link the customer had been sent.
      const { data: existing, error: existingError } = await supabase
        .from("client_portal_tokens")
        .select("token, expires_at, revoked, revoked_at")
        .eq("customer_id", customerId)
        .maybeSingle();
      if (existingError) throw existingError;

      let token = existing?.token as string | undefined;
      // revoked_at is read as well as revoked: the schema carries both, and a
      // revocation written to the timestamp alone used to leave the link live.
      // A missing expiry counts as NOT valid — this is a bearer credential for
      // a customer's billing page, and "no stated lifetime" is the bug this
      // whole surface was just audited for, not a licence to reuse it forever.
      const stillValid =
        existing && !existing.revoked && !existing.revoked_at &&
        !!existing.expires_at && new Date(existing.expires_at) > new Date();

      if (!stillValid) {
        // Two v4 UUIDs, hyphens stripped: 244 bits from the platform CSPRNG.
        // Comfortably unguessable, and the same shape the edge functions mint.
        const newToken = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        // 90 days, matching the DEFAULT on client_portal_tokens.expires_at and
        // the ceiling enforced by client_portal_token_guard(). This asked for
        // 365; the database now silently clamps that, so saying 365 here would
        // only mean the code and the row disagreed.
        // INSERT, not upsert. This was `.upsert(..., { onConflict: "customer_id" })`
        // and there is no unique constraint on customer_id -- the only unique
        // objects on this table are (id), (company_id, id) and (token) -- so
        // every call raised 42P10 and this screen has never worked in
        // production.
        //
        // The fix is not to add that constraint. A customer legitimately holds
        // MANY tokens: send-quote-email, send-document-sms and manage-invoices
        // each mint one per document. A unique on customer_id would break all
        // three. The reuse case is already handled above by `stillValid`, so
        // reaching here means we genuinely want a new row.
        const { data: inserted, error } = await supabase
          .from("client_portal_tokens")
          .insert({
            customer_id: customerId,
            token: newToken,
            revoked: false,
            revoked_at: null,
            expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .select("token")
          .single();
        if (error) throw error;
        token = inserted.token;
      }

      setPortalUrl(`${window.location.origin}/portal/${token}`);
    } catch (e: any) {
      toast({ title: "Failed to open preview", description: e.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Client Hub Preview</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Preview exactly what a client sees in their portal. Select a customer to load their hub below.
        </p>
      </div>

      <Card className="border-border">
        <CardContent className="pt-6 space-y-4">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
            <div className="flex-1 space-y-1.5">
              <Label>Customer</Label>
              <CustomerCombobox
                customers={customers as any}
                value={customerId}
                onValueChange={setCustomerId}
                placeholder="Select a customer to preview..."
              />
            </div>
            <Button onClick={openPreview} disabled={!customerId || loading}>
              {loading ? "Loading..." : "Load Preview"}
            </Button>
            {portalUrl && (
              <Button variant="outline" onClick={() => openExternal(portalUrl)}>
                <ExternalLink className="h-4 w-4 mr-1.5" /> Open in new tab
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {portalUrl && (
        <Card className="border-border overflow-hidden">
          <div className="bg-muted/40 px-4 py-2 text-xs text-muted-foreground border-b border-border flex items-center justify-between">
            <span className="truncate">{portalUrl}</span>
            <span className="ml-2 shrink-0">Client view</span>
          </div>
          <iframe
            src={portalUrl}
            title="Client Hub Preview"
            className="w-full h-[800px] bg-background"
          />
        </Card>
      )}
    </div>
  );
}

export default ClientHubPreviewContent;
