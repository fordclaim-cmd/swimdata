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
        .select("token, expires_at, revoked")
        .eq("customer_id", customerId)
        .maybeSingle();
      if (existingError) throw existingError;

      let token = existing?.token as string | undefined;
      const stillValid =
        existing && !existing.revoked && new Date(existing.expires_at) > new Date();

      if (!stillValid) {
        const newToken = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        const { data: upserted, error } = await supabase
          .from("client_portal_tokens")
          .upsert(
            { customer_id: customerId, token: newToken, revoked: false, expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString() },
            { onConflict: "customer_id" }
          )
          .select("token")
          .single();
        if (error) throw error;
        token = upserted.token;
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
              <Button variant="outline" onClick={() => window.open(portalUrl, "_blank")}>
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
