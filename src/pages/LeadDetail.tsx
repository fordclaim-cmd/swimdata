import { RecordProvenance } from "@/components/RecordProvenance";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import { isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE, findCustomerByEmail } from "@/lib/duplicate-email";
import { findCustomerByPhone, DUPLICATE_PHONE_MESSAGE } from "@/lib/duplicate-phone";
import { useState, useEffect } from "react";
import { formatZip, formatState } from "@/lib/address-utils";
import { logActivity } from "@/lib/activity-log";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  ArrowLeft, Mail, Phone, MapPin, StickyNote, Calendar, Megaphone,
  UserCheck, Home, Edit, Loader2, Save, Plus, X,
  Inbox, FileText, Wrench, CircleDollarSign, Users, Receipt, ClipboardCheck,
  Globe, Tag, LayoutTemplate, Link2, Archive, Zap, Trash2, RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { format } from "date-fns";
import { geocodeAddress, PlaceDetailsResult } from "@/lib/geocode";
import AddressAutocomplete from "@/components/AddressAutocomplete";
import CommsTab from "@/components/CommsTab";
import MobileHeader from "@/components/MobileHeader";
import AutopayLinkDialog from "@/components/AutopayLinkDialog";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { archiveCustomers } from "@/lib/archive-customer";
import { usePhoneHref } from "@/hooks/use-phone-href";
import { PhoneLink } from "@/components/PhoneLink";



import { LEAD_SOURCES } from "@/lib/lead-sources";
import { SERVICE_REQUESTS } from "@/lib/service-requests";

const PIPELINE_LABELS: Record<string, { label: string; color: string }> = {
  lead: { label: "Lead", color: "bg-blue-500" },
  contacted: { label: "Contacted", color: "bg-amber-500" },
  scheduled: { label: "Scheduled", color: "bg-purple-500" },
  quote_sent: { label: "Quote Sent", color: "bg-cyan-500" },
  job_created: { label: "Job Created", color: "bg-indigo-500" },
  invoice_sent: { label: "Invoice Sent", color: "bg-emerald-500" },
  closed: { label: "Closed", color: "bg-emerald-500" },
  archived: { label: "Archived", color: "bg-muted-foreground" },
};

// Forward-only pipeline order. Leads cannot move backward (e.g. scheduled → contacted).
const PIPELINE_ORDER = ["lead", "contacted", "scheduled", "quote_sent", "job_created", "invoice_sent", "closed"] as const;
const pipelineRank = (s: string) => {
  const i = (PIPELINE_ORDER as readonly string[]).indexOf(s);
  return i === -1 ? -1 : i;
};

// Work Order passes the lead as ?lead=, like the page's Schedule Work Order
// button: that prefills the inspection and moves the pipeline, which ?customer=
// did not. Expense carries new=1 because Expenses opens its form only on that.
const FAB_ITEMS = [
  { label: "Work Order", icon: Inbox, color: "text-[hsl(25,80%,50%)]", bg: "bg-[hsl(25,80%,50%)]/10", path: "/requests/new", param: "lead" },
  { label: "Task", icon: ClipboardCheck, color: "text-[hsl(210,60%,40%)]", bg: "bg-[hsl(210,60%,40%)]/10", path: "/tasks" },
  { label: "Expense", icon: Receipt, color: "text-[hsl(25,60%,40%)]", bg: "bg-[hsl(25,60%,40%)]/10", path: "/expenses?new=1" },
  { label: "Invoice", icon: CircleDollarSign, color: "text-[hsl(200,60%,35%)]", bg: "bg-[hsl(200,60%,35%)]/10", path: "/invoices/new" },
  { label: "Quote", icon: FileText, color: "text-[hsl(345,40%,40%)]", bg: "bg-[hsl(345,40%,40%)]/10", path: "/quotes/new" },
  { label: "Job", icon: Wrench, color: "text-[hsl(120,50%,35%)]", bg: "bg-[hsl(120,50%,35%)]/10", path: "/jobs/new" },
  { label: "Client", icon: Users, color: "text-foreground", bg: "bg-primary/10", path: "/add" },
];

export default function LeadDetail({ leadId, embedded = false }: { leadId?: string; embedded?: boolean } = {}) {
  const { id: routeId } = useParams<{ id: string }>();
  const id = leadId ?? routeId;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isAdmin, isManager, user } = useAuth();
  const [convertOpen, setConvertOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [createProperty, setCreateProperty] = useState(true);
  const [poolName, setPoolName] = useState("Main Pool");
  const [geocoding, setGeocoding] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"details" | "comms">("details");
  const [autopayOpen, setAutopayOpen] = useState(false);

  // Inline edit state
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: "", email: "", phone: "", notes: "", lead_source: "", service_requested: "",
    address: "", city: "", state: "", zip: "", lead_pipeline_status: "lead",
  });

  const { data: lead, isLoading } = useQuery({
    queryKey: ["lead-detail", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!id,
  });

  const phoneHref = usePhoneHref(lead?.phone);

  // Last contacted (most recent call or text tied to this lead)

  const { data: lastContactedAt } = useQuery({
    queryKey: ["lead-last-contact", id],
    queryFn: async () => {
      const [calls, msgs] = await Promise.all([
        supabase.from("comm_calls").select("created_at, completed_at").eq("customer_id", id!).order("created_at", { ascending: false }).limit(1),
        supabase.from("comm_messages").select("created_at").eq("customer_id", id!).order("created_at", { ascending: false }).limit(1),
      ]);
      const times: number[] = [];
      (calls.data || []).forEach((c: any) => times.push(new Date(c.completed_at || c.created_at).getTime()));
      (msgs.data || []).forEach((m: any) => times.push(new Date(m.created_at).getTime()));
      if (!times.length) return null;
      return new Date(Math.max(...times)).toISOString();
    },
    enabled: !!id,
    staleTime: 0,
  });

  // Sync form state with lead data
  useEffect(() => {
    if (lead) {
      setForm({
        name: lead.name || "",
        email: lead.email || "",
        phone: lead.phone || "",
        notes: lead.notes || "",
        lead_source: (lead as any).lead_source || "",
        service_requested: (lead as any).service_requested || "",
        address: (lead as any).address || "",
        city: (lead as any).city || "",
        state: (lead as any).state || "",
        zip: (lead as any).zip || "",
        lead_pipeline_status: (lead as any).lead_pipeline_status || "lead",
      });
    }
  }, [lead]);

  const startEdit = () => setEditing(true);
  const cancelEdit = () => {
    if (lead) {
      setForm({
        name: lead.name || "",
        email: lead.email || "",
        phone: lead.phone || "",
        notes: lead.notes || "",
        lead_source: (lead as any).lead_source || "",
        service_requested: (lead as any).service_requested || "",
        address: (lead as any).address || "",
        city: (lead as any).city || "",
        state: (lead as any).state || "",
        zip: (lead as any).zip || "",
        lead_pipeline_status: (lead as any).lead_pipeline_status || "lead",
      });
    }
    setEditing(false);
  };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error("Name is required"); return; }
    // Enforce forward-only pipeline transitions
    const currentStatus = (lead as any)?.lead_pipeline_status || "lead";
    const currentRank = pipelineRank(currentStatus);
    const nextRank = pipelineRank(form.lead_pipeline_status);
    if (currentRank !== -1 && nextRank !== -1 && nextRank < currentRank) {
      toast.error("Leads can't move backward in the pipeline");
      return;
    }
    const addrError = validateAddressParts({ address: form.address, state: form.state, zip: form.zip });
    if (addrError) { toast.error(addrError); return; }
    setSaving(true);
    if (form.email.trim()) {
      const dupeEmail = await findCustomerByEmail(form.email, id!);
      if (dupeEmail) { setSaving(false); toast.error(`${DUPLICATE_EMAIL_MESSAGE} (${dupeEmail.name})`); return; }
    }
    if (form.phone.trim()) {
      const dupePhone = await findCustomerByPhone(form.phone, id!);
      if (dupePhone) { setSaving(false); toast.error(`${DUPLICATE_PHONE_MESSAGE} (${dupePhone.name})`); return; }
    }
    const { error } = await supabase
      .from("customers")
      .update({
        name: form.name.trim(),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        notes: form.notes.trim() || null,
        lead_source: form.lead_source || null,
        service_requested: form.service_requested.trim() || null,
        address: form.address.trim() || null,
        city: form.city.trim() || null,
        state: normalizeState(form.state) || null,
        zip: form.zip.trim() || null,
        lead_pipeline_status: form.lead_pipeline_status,
      })
      .eq("id", id!);
    setSaving(false);
    if (error) { toast.error(isDuplicateEmailError(error) ? DUPLICATE_EMAIL_MESSAGE : "Failed to update lead"); return; }
    toast.success("Lead updated");
    logActivity({ action: "updated", entityType: "customer", entityId: id!, entityLabel: form.name, metadata: { status: "lead" } });
    setEditing(false);
    queryClient.invalidateQueries({ queryKey: ["lead-detail", id] });
    queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
  };

  const handleGeocode = async () => {
    return handleGeocodeImpl();
  };
  async function handleArchive() {
    if (!id) return;
    if (!confirm("Archive this lead? It will be removed from the pipeline.")) return;
    try {
      // Use the shared archive flow so properties, routes, visits, work orders
      // and jobs are cleaned up instead of being orphaned.
      await archiveCustomers([id], "Other", "Archived from lead detail", user?.id);
      await supabase.from("customers").update({ lead_pipeline_status: "archived" }).eq("id", id);
    } catch (e: any) {
      toast.error("Failed to archive lead", { description: e?.message });
      return;
    }
    toast.success("Lead archived");
    logActivity({ action: "archived", entityType: "customer", entityId: id, entityLabel: form.name || (lead as any)?.name || "Lead" });
    queryClient.invalidateQueries({ queryKey: ["lead-detail", id] });
    queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
    navigate("/leads");
  }

  async function handleActivateLead() {
    if (!id) return;
    const { error } = await supabase
      .from("customers")
      .update({ lead_pipeline_status: "lead", status: "lead" })
      .eq("id", id);
    if (error) { toast.error("Failed to activate lead"); return; }
    toast.success("Lead activated");
    queryClient.invalidateQueries({ queryKey: ["lead-detail", id] });
    queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
  }

  async function handleDeleteLead() {
    if (!id) return;
    const { error } = await supabase.from("customers").delete().eq("id", id);
    if (error) { toast.error("Failed to delete lead"); return; }
    setDeleteDialog(false);
    toast.success("Lead deleted");
    queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
    navigate("/leads");
  }
  async function handleGeocodeImpl() {
    if (!form.address.trim()) return;
    setGeocoding(true);
    const result = await geocodeAddress(`${form.address}, ${form.city} ${form.state} ${form.zip}`.trim());
    setGeocoding(false);
    if (result) {
      setForm(f => ({
        ...f,
        city: result.city || f.city,
        state: result.state || f.state,
        zip: result.zip || f.zip,
      }));
      toast.success("Address verified");
    } else {
      toast.error("Could not verify address");
    }
  };

  const handleConvert = async () => {
    if (!lead) return;
    setConverting(true);
    const { error: updateErr } = await supabase
      .from("customers")
      .update({ status: "active" })
      .eq("id", id!);
    if (updateErr) {
      toast.error("Failed to convert lead");
      setConverting(false);
      return;
    }
    let poolCreated = false;
    if (createProperty && (lead as any).address) {
      // Don't create a duplicate property if one already exists at this address
      const addr = String((lead as any).address).trim();
      // The insert below is gated entirely on this list being empty, so a
      // discarded error read as "no properties yet" and created a duplicate at
      // the same address every time the convert button was pressed.
      const { data: existing, error: existingError } = await supabase
        .from("locations")
        .select("id, address")
        .eq("customer_id", id!);
      const dupe = existingError
        ? undefined
        : (existing || []).find((l: any) => (l.address || "").trim().toLowerCase() === addr.toLowerCase());
      if (existingError) {
        // The lead is already converted at this point, so carry on rather than
        // abandoning the flow — just don't insert a property we can't prove is
        // missing. `poolCreated` stays false, which routes the user to the
        // client page with the add-pool dialog primed.
        toast.error("Couldn't check for an existing property", {
          description: `${existingError.message}. Add the pool from the client page.`,
        });
      } else if (dupe || (existing && existing.length > 0)) {
        poolCreated = true;
      } else {
      const { error: locErr } = await supabase
        .from("properties")
        .insert({
          customer_id: id!,
          nickname: poolName.trim() || "Main Pool",
          line1: addr,
          city: (lead as any).city || null,
          state: (lead as any).state || null,
          postal_code: (lead as any).zip || null,
        });
      if (locErr) toast.error("Client created but failed to create property");
      else poolCreated = true;
      }
    }
    setConverting(false);
    toast.success("Lead converted to client!");
    logActivity({ action: "updated", entityType: "customer", entityId: id!, entityLabel: lead?.name || "Lead", metadata: { converted: true } });
    queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
    // If no pool was created during conversion, check if one already exists.
    // If not, drop the user into the customer page with the add-pool dialog primed.
    if (!poolCreated) {
      const { count, error: locationsError } = await supabase
        .from("locations")
        .select("id", { count: "exact", head: true })
        .eq("customer_id", id!);
      if (locationsError) console.error("Couldn't read locations", locationsError);
      if (!count || count === 0) {
        navigate(`/customer/${id}?addPool=1`);
        return;
      }
    }
    navigate(`/customer/${id}`);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!lead) {
    return (
      <div className="p-6 text-center">
        <p className="text-muted-foreground">Lead not found</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate(-1)}>Back</Button>
      </div>
    );
  }

  const pipeline = PIPELINE_LABELS[(lead as any).lead_pipeline_status] || PIPELINE_LABELS.lead;
  const isLeadArchived = (lead as any).status === "archived" || (lead as any).lead_pipeline_status === "archived";
  const hasAddress = !!(lead as any).address;
  const inputCls = "w-full rounded-lg border border-input bg-card py-2.5 px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring";
  const labelCls = "block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1";
  const readOnlyCls = "w-full rounded-lg border border-border bg-muted/50 py-2.5 px-3 text-sm text-muted-foreground cursor-not-allowed";

  // Webhook metadata fields (read-only)
  const webhookMeta = {
    utm_source: (lead as any).utm_source,
    utm_medium: (lead as any).utm_medium,
    utm_campaign: (lead as any).utm_campaign,
    campaign_name: (lead as any).campaign_name,
    ad_name: (lead as any).ad_name,
    form_name: (lead as any).form_name,
    landing_page_url: (lead as any).landing_page_url,
  };
  const hasWebhookMeta = Object.values(webhookMeta).some(Boolean);

  return (
    <div className={embedded ? "bg-background pb-6" : "min-h-screen bg-background pb-24"}>
      {/* Mobile header */}
      {!embedded && (
      <MobileHeader
        title={lead.name}
        onBack={() => navigate(-1)}
        rightActions={
          <div className="flex items-center gap-1">
            {!editing ? (
              <button onClick={startEdit} className="p-1.5 rounded-lg hover:bg-white/10 transition-colors">
                <Edit className="h-4.5 w-4.5 text-primary-foreground" />
              </button>
            ) : (
              <div className="flex items-center gap-1">
                <button onClick={cancelEdit} className="p-1.5 rounded-lg hover:bg-white/10 transition-colors">
                  <X className="h-4.5 w-4.5 text-primary-foreground" />
                </button>
                {isLeadArchived ? (
                  <button onClick={handleActivateLead} className="p-1.5 rounded-lg hover:bg-white/10 transition-colors" aria-label="Activate lead">
                    <RotateCcw className="h-4.5 w-4.5 text-emerald-400" />
                  </button>
                ) : (
                  <button onClick={handleArchive} className="p-1.5 rounded-lg hover:bg-white/10 transition-colors" aria-label="Archive lead">
                    <Archive className="h-4.5 w-4.5 text-primary-foreground" />
                  </button>
                )}
                <button onClick={handleSave} disabled={saving} className="p-1.5 rounded-lg hover:bg-white/10 transition-colors">
                  {saving ? <Loader2 className="h-4.5 w-4.5 text-primary-foreground animate-spin" /> : <Save className="h-4.5 w-4.5 text-primary-foreground" />}
                </button>
              </div>
            )}
          </div>
        }
      />
      )}

      {/* Desktop back + edit controls */}
      <div className={embedded ? "block px-4 pt-2" : "hidden md:block p-6 max-w-3xl mx-auto"}>
        <div className="flex items-center justify-between mb-4">
          {embedded ? <div /> : (
            <button onClick={() => navigate(-1)} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" /> Back to Pipeline
            </button>
          )}
          <div className="flex items-center gap-2">
            {editing ? (
              <>
                <Button variant="outline" size="sm" onClick={cancelEdit}>
                  <X className="h-4 w-4 mr-1" /> Cancel
                </Button>
                {isLeadArchived ? (
                  <>
                    <Button variant="outline" size="sm" onClick={handleActivateLead} className="border-emerald-600/40 text-emerald-600 hover:text-emerald-600">
                      <RotateCcw className="h-4 w-4 mr-1" /> Activate Lead
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setDeleteDialog(true)} className="text-destructive hover:text-destructive">
                      <Trash2 className="h-4 w-4 mr-1" /> Delete
                    </Button>
                  </>
                ) : (
                  <Button variant="outline" size="sm" onClick={handleArchive} className="text-destructive hover:text-destructive">
                    <Archive className="h-4 w-4 mr-1" /> Archive
                  </Button>
                )}
                <Button size="sm" onClick={handleSave} disabled={saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
                  Save
                </Button>
              </>
            ) : (
              <Button variant="outline" size="sm" onClick={startEdit}>
                <Edit className="h-4 w-4 mr-1" /> Edit
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Pipeline badge + Schedule CTA */}
      <div className="px-4 pt-3 md:pt-0 md:px-6 max-w-3xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          {editing ? (
            <select
              value={form.lead_pipeline_status}
              onChange={(e) => setForm(f => ({ ...f, lead_pipeline_status: e.target.value }))}
              className="rounded-lg border border-input bg-card py-1.5 px-3 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {Object.entries(PIPELINE_LABELS).map(([key, val]) => {
                const currentRank = pipelineRank((lead as any)?.lead_pipeline_status || "lead");
                const optRank = pipelineRank(key);
                // Allow current stage, any forward stage, and 'archived'. No backward moves.
                const disabled = optRank !== -1 && currentRank !== -1 && optRank < currentRank;
                return (
                  <option key={key} value={key} disabled={disabled}>
                    {val.label}{disabled ? " (locked)" : ""}
                  </option>
                );
              })}
            </select>
          ) : (
            <Badge variant="outline" className="gap-1.5 text-xs">
              <div className={`h-2 w-2 rounded-full ${pipeline.color}`} />
              {pipeline.label}
            </Badge>
          )}
          <Button
            size="sm"
            onClick={() => navigate(`/requests/new?lead=${id}`)}
            className="bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs"
          >
            <Inbox className="h-3.5 w-3.5 mr-1" /> Schedule Work Order
          </Button>
        </div>


        {/* One-click Autopay enrollment (Admins & managers) */}
        {(isAdmin || isManager) && (
          <Button
            size="sm"
            onClick={() => setAutopayOpen(true)}
            className="w-full mb-4 h-9 bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
          >
            <Zap className="h-4 w-4" /> Send Autopay Setup Link
          </Button>
        )}

        {/* Created date */}
        <p className="text-xs text-muted-foreground mb-4">
          Created {format(new Date(lead.created_at), "MMM d, yyyy 'at' h:mm a")}
          {" · "}Last Contacted:{" "}
          {lastContactedAt ? format(new Date(lastContactedAt), "MMM d, yyyy 'at' h:mm a") : "—"}
        </p>

        {/* Tabs */}
        <div className="flex gap-1 mb-4 bg-muted/40 rounded-xl p-1">
          {(["details", "comms"] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={cn(
                "flex-1 py-2 text-xs font-semibold rounded-md transition-colors capitalize",
                activeTab === tab
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {tab === "comms" ? "Communications" : "Details"}
            </button>
          ))}
        </div>

        {/* Details tab */}
        {activeTab === "details" && (
          <div className="space-y-3">
            {/* Name */}
            {editing ? (
              <div className="bg-card rounded-2xl border border-border p-4">
                <label className={labelCls}>Name *</label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm(f => ({ ...f, name: e.target.value }))}
                  className={inputCls}
                  placeholder="Lead name"
                />
              </div>
            ) : (
              <div className="bg-card rounded-2xl border border-border p-4">
                <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Name</h3>
                <p className="text-lg font-semibold text-foreground">
                  {(lead as any).business_name || lead.name}
                </p>
                {(lead as any).business_name && lead.name && (lead as any).business_name !== lead.name && (
                  <p className="text-sm text-muted-foreground">{lead.name}</p>
                )}
              </div>
            )}

            {/* Contact card */}
            <div className="bg-card rounded-2xl border border-border p-4 space-y-3">
              <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Contact Info</h3>
              {editing ? (
                <div className="space-y-3">
                  <div>
                    <label className={labelCls}>Email</label>
                    <input
                      type="email"
                      value={form.email}
                      onChange={(e) => setForm(f => ({ ...f, email: e.target.value }))}
                      className={inputCls}
                      placeholder="email@example.com"
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Phone</label>
                    <input
                      type="tel"
                      value={form.phone}
                      onChange={(e) => setForm(f => ({ ...f, phone: e.target.value }))}
                      className={inputCls}
                      placeholder="(555) 123-4567"
                    />
                  </div>
                </div>
              ) : (
                <>
                  {lead.phone && (
                    <div className="flex items-center gap-2">
                      <PhoneLink
                        phone={lead.phone}
                        className="flex items-center gap-3 text-sm text-primary"
                      >
                        <Phone className="h-4 w-4 shrink-0" />
                        <span>{lead.phone}</span>
                      </PhoneLink>
                      <button
                        onClick={() => { navigator.clipboard.writeText(lead.phone!); toast.success("Phone number copied"); }}
                        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                        title="Copy number"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                      </button>
                    </div>
                  )}

                  {lead.email && (
                    <a href={`mailto:${lead.email}`} className="flex items-center gap-3 text-sm text-primary">
                      <Mail className="h-4 w-4 shrink-0" />
                      <span>{lead.email}</span>
                    </a>
                  )}
                  {!lead.phone && !lead.email && (
                    <p className="text-xs text-muted-foreground">No contact info</p>
                  )}
                </>
              )}

              {/* Tracking & Attribution — inline in contact card */}
              {hasWebhookMeta && (
                <>
                  <div className="border-t border-border pt-3 mt-1">
                    <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2 flex items-center gap-1.5">
                      <Globe className="h-3 w-3" /> Tracking &amp; Attribution
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(lead as any).lead_source && (
                        <div className="flex items-center gap-2 text-sm">
                          <Megaphone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">Lead Source:</span>
                          <span className="text-foreground font-medium">{(lead as any).lead_source}</span>
                        </div>
                      )}
                      {webhookMeta.utm_source && (
                        <div className="flex items-center gap-2 text-sm">
                          <Tag className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">UTM Source:</span>
                          <span className="text-foreground font-medium">{webhookMeta.utm_source}</span>
                        </div>
                      )}
                      {webhookMeta.utm_medium && (
                        <div className="flex items-center gap-2 text-sm">
                          <Tag className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">UTM Medium:</span>
                          <span className="text-foreground font-medium">{webhookMeta.utm_medium}</span>
                        </div>
                      )}
                      {webhookMeta.utm_campaign && (
                        <div className="flex items-center gap-2 text-sm">
                          <Tag className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">UTM Campaign:</span>
                          <span className="text-foreground font-medium">{webhookMeta.utm_campaign}</span>
                        </div>
                      )}
                      {webhookMeta.campaign_name && (
                        <div className="flex items-center gap-2 text-sm">
                          <Megaphone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">Campaign:</span>
                          <span className="text-foreground font-medium">{webhookMeta.campaign_name}</span>
                        </div>
                      )}
                      {webhookMeta.ad_name && (
                        <div className="flex items-center gap-2 text-sm">
                          <LayoutTemplate className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">Ad Name:</span>
                          <span className="text-foreground font-medium">{webhookMeta.ad_name}</span>
                        </div>
                      )}
                      {webhookMeta.form_name && (
                        <div className="flex items-center gap-2 text-sm">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">Form Name:</span>
                          <span className="text-foreground font-medium">{webhookMeta.form_name}</span>
                        </div>
                      )}
                      {webhookMeta.landing_page_url && (
                        <div className="flex items-center gap-2 text-sm col-span-full">
                          <Link2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-muted-foreground">Landing Page:</span>
                          <a href={webhookMeta.landing_page_url} target="_blank" rel="noopener noreferrer" className="text-primary truncate hover:underline">
                            {webhookMeta.landing_page_url}
                          </a>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Pool quote details */}
            {(() => {
              const l: any = lead;
              const hasPoolQuote = l.pool_size || l.pool_type || l.zone || l.has_spa || l.has_screen_enclosure || l.heavy_debris_load || l.estimate_low != null || l.estimate_high != null;
              if (!hasPoolQuote) return null;
              const addons = [
                l.has_spa && "Attached spa",
                l.has_screen_enclosure && "Screen enclosure",
                l.heavy_debris_load && "Heavy tree / debris load",
              ].filter(Boolean).join(", ");
              return (
                <div className="bg-card rounded-xl border border-border p-4 space-y-2">
                  <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Pool Quote Details</h3>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    {l.pool_size && (<div><div className="text-[10px] text-muted-foreground uppercase tracking-wider">Pool size</div><div className="text-foreground font-medium">{l.pool_size}</div></div>)}
                    {l.pool_type && (<div><div className="text-[10px] text-muted-foreground uppercase tracking-wider">Pool type</div><div className="text-foreground font-medium">{l.pool_type}</div></div>)}
                    {l.zone && (<div><div className="text-[10px] text-muted-foreground uppercase tracking-wider">Zone</div><div className="text-foreground font-medium">{l.zone}</div></div>)}
                    {addons && (<div className="col-span-2"><div className="text-[10px] text-muted-foreground uppercase tracking-wider">Add-ons</div><div className="text-foreground font-medium">{addons}</div></div>)}
                    {(l.estimate_low != null && l.estimate_high != null) && (
                      <div className="col-span-2"><div className="text-[10px] text-muted-foreground uppercase tracking-wider">Quote estimate</div><div className="text-foreground font-medium">${l.estimate_low} – ${l.estimate_high}/mo</div></div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Address card */}
            <div className="bg-card rounded-xl border border-border p-4 space-y-2">
              <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Address</h3>
              {editing ? (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <AddressAutocomplete
                      value={form.address}
                      onChange={(val) => setForm(f => ({ ...f, address: val }))}
                      onSelect={(details: PlaceDetailsResult) => {
                        setForm(f => ({
                          ...f,
                          address: details.address || f.address,
                          city: details.city || f.city,
                          state: details.state || f.state,
                          zip: details.zip || f.zip,
                        }));
                        toast.success("Address verified");
                      }}
                      className={inputCls}
                    />
                    <button
                      type="button"
                      onClick={handleGeocode}
                      disabled={geocoding}
                      className="shrink-0 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-foreground hover:bg-accent/80 disabled:opacity-50 transition-colors"
                    >
                      {geocoding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify"}
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>City</label>
                      <input type="text" value={form.city} onChange={(e) => setForm(f => ({ ...f, city: e.target.value }))} className={inputCls} />
                    </div>
                    <div>
                      <label className={labelCls}>State</label>
                      <input type="text" value={form.state} onChange={(e) => setForm(f => ({ ...f, state: formatState(e.target.value) }))} className={inputCls} maxLength={2} />
                    </div>
                    <div>
                      <label className={labelCls}>Zip</label>
                      <input type="text" inputMode="numeric" value={form.zip} onChange={(e) => setForm(f => ({ ...f, zip: formatZip(e.target.value) }))} className={inputCls} maxLength={5} />
                    </div>
                  </div>
                </div>
              ) : hasAddress ? (
                <div className="flex items-start gap-3 text-sm text-foreground">
                  <MapPin className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <span>
                    {(lead as any).address}
                    {(lead as any).city && `, ${(lead as any).city}`}
                    {(lead as any).state && `, ${(lead as any).state}`}
                    {(lead as any).zip && ` ${(lead as any).zip}`}
                  </span>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No address on file</p>
              )}
            </div>

            {/* Lead details card */}
            <div className="bg-card rounded-2xl border border-border p-4 space-y-3">
              <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Lead Info</h3>
              {editing ? (
                <div className="space-y-3">
                  <div>
                    <label className={labelCls}>Lead Source</label>
                    <select
                      value={form.lead_source}
                      onChange={(e) => setForm(f => ({ ...f, lead_source: e.target.value }))}
                      className={inputCls}
                    >
                      <option value="">Select source...</option>
                      {LEAD_SOURCES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Service Requested <span className="text-destructive">*</span></label>
                    <input
                      type="text"
                      list="lead-service-requested-options"
                      value={form.service_requested}
                      onChange={(e) => setForm(f => ({ ...f, service_requested: e.target.value }))}
                      placeholder="Select or type a service..."
                      className={inputCls}
                      maxLength={60}
                    />
                    <datalist id="lead-service-requested-options">
                      {SERVICE_REQUESTS.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-3 text-sm">
                    <Megaphone className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground">Source:</span>
                    <span className="text-foreground font-medium">{(lead as any).lead_source || "—"}</span>
                  </div>
                  <div className="flex items-center gap-3 text-sm">
                    <Wrench className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground">Service:</span>
                    <span className="text-foreground font-medium">{(lead as any).service_requested || "—"}</span>
                  </div>
                  <div className="flex items-center gap-3 text-sm">
                    <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground">Created:</span>
                    <span className="text-foreground font-medium">{format(new Date(lead.created_at), "MMM d, yyyy")}</span>
                  </div>
                  <div className="flex items-center gap-3 text-sm">
                    <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground">Last Contacted:</span>
                    <span className="text-foreground font-medium">
                      {lastContactedAt ? format(new Date(lastContactedAt), "MMM d, yyyy h:mm a") : "—"}
                    </span>
                  </div>
                </>
              )}
            </div>

            {/* Notes card */}
            <div className="bg-card rounded-xl border border-border p-4 space-y-2">
              <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                <StickyNote className="h-3.5 w-3.5" /> Notes
              </h3>
              {editing ? (
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm(f => ({ ...f, notes: e.target.value }))}
                  className={inputCls}
                  rows={4}
                  placeholder="Add notes..."
                />
              ) : lead.notes ? (
                <p className="text-sm text-foreground whitespace-pre-wrap">{lead.notes}</p>
              ) : (
                <p className="text-xs text-muted-foreground">No notes</p>
              )}
            </div>

            <RecordProvenance record={lead as any} className="px-1" createdLabel="Created" />

            {/* Archive / Activate / Delete */}
            <div className="flex gap-2">
              {isLeadArchived ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleActivateLead}
                    className="flex-1 h-10 border-emerald-600/40 bg-primary/10 text-emerald-600 hover:bg-primary/20 gap-1.5"
                  >
                    <RotateCcw className="h-4 w-4" /> Activate Lead
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setDeleteDialog(true)}
                    className="flex-1 h-10 border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/20 gap-1.5"
                  >
                    <Trash2 className="h-4 w-4" /> Delete Lead
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleArchive}
                  className="flex-1 h-10 border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/20 gap-1.5"
                >
                  <Archive className="h-4 w-4" /> Archive Lead
                </Button>
              )}
            </div>

            {/* Convert to Client */}
            {(lead as any).status !== "active" && (
              <Button
                size="sm"
                onClick={() => setConvertOpen(true)}
                className="w-full h-10 bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
              >
                <UserCheck className="h-4 w-4" /> Convert to Client
              </Button>
            )}

          </div>
        )}

        {/* Comms tab */}
        {activeTab === "comms" && (
          <div className="bg-card rounded-xl border border-border overflow-hidden">
            {lead.phone ? (
              <CommsTab phone={lead.phone} />
            ) : (
              <p className="text-sm text-muted-foreground text-center py-8">No phone number to show communications</p>
            )}
          </div>
        )}
      </div>

      {/* FAB */}
      {!embedded && (
      <>
      {fabOpen && (
        <div className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm" onClick={() => setFabOpen(false)} />
      )}
      <div className="md:hidden fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-50 flex flex-col items-end gap-3">
        {fabOpen && (
          <div className="flex flex-col items-end gap-2.5 animate-in fade-in slide-in-from-bottom-4 duration-200">
            {FAB_ITEMS.map((item) => (
              <button
                key={item.label}
                onClick={() => { setFabOpen(false); navigate(`${item.path}${item.path.includes('?') ? '&' : '?'}${item.param ?? "customer"}=${id}`); }}
                className="flex items-center gap-3"
              >
                <span className="text-sm font-semibold text-foreground">{item.label}</span>
                <div className={cn("h-11 w-11 rounded-full flex items-center justify-center shadow-md", "bg-card border border-border")}>
                  <item.icon className={cn("h-5 w-5", item.color)} />
                </div>
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => setFabOpen(!fabOpen)}
          className={cn(
            "h-14 w-14 rounded-full flex items-center justify-center shadow-lg transition-all duration-200",
            fabOpen ? "bg-foreground rotate-45" : "bg-[hsl(200,40%,25%)]"
          )}
        >
          <Plus className="h-7 w-7 text-white" />
        </button>
      </div>
      </>
      )}

      {/* Convert Dialog */}
      <Dialog open={convertOpen} onOpenChange={setConvertOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Convert Lead to Client</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              This will change <strong>{lead.name}</strong> from a lead to an active client.
            </p>
            {hasAddress && (
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={createProperty}
                    onChange={(e) => setCreateProperty(e.target.checked)}
                    className="rounded"
                  />
                  Create a property from the lead's address
                </label>
                {createProperty && (
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1">Property Name</label>
                    <input
                      type="text"
                      value={poolName}
                      onChange={(e) => setPoolName(e.target.value)}
                      placeholder="Main Pool"
                      className={inputCls}
                    />
                    <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                      <Home className="h-3 w-3" /> {(lead as any).address}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConvertOpen(false)}>Cancel</Button>
            <Button onClick={handleConvert} disabled={converting} className="bg-primary hover:bg-primary/90 text-primary-foreground">
              {converting ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <UserCheck className="h-4 w-4 mr-1.5" />}
              Convert to Client
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeleteConfirmDialog
        open={deleteDialog}
        onOpenChange={setDeleteDialog}
        title="Delete Lead"
        description="This permanently deletes this lead and all of its related records."
        onConfirm={handleDeleteLead}
      />

      {(isAdmin || isManager) && (
        <AutopayLinkDialog
          open={autopayOpen}
          onOpenChange={setAutopayOpen}
          leadId={id!}
          leadName={lead.name}
          leadEmail={lead.email}
          leadPhone={lead.phone}
        />
      )}
    </div>
  );
}
