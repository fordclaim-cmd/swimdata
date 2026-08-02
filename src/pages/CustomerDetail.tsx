import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import { isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE } from "@/lib/duplicate-email";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useState, useEffect, useMemo } from "react";
import PhoneInput from "@/components/PhoneInput";
import { formatZip, formatState } from "@/lib/address-utils";
import { logActivity } from "@/lib/activity-log";
import { useQuery } from "@tanstack/react-query";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { format, formatDistanceToNow } from "date-fns";
import {
  Plus, Pencil, MapPin, Clock, Loader2, Archive, MessageCircle, Send,
  Phone, FileText, ChevronDown, Trash2, DollarSign, Ban, RefreshCw,
  Mail, User, StickyNote, CalendarDays, Navigation, MoreHorizontal,
  FileQuestion, Wrench, Receipt, Home, CreditCard, Star, Tag,
  Inbox, ClipboardCheck, CircleDollarSign, Users,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import MobileHeader from "@/components/MobileHeader";
import CommsTab from "@/components/CommsTab";

interface CustomerData { id: string; name: string; first_name?: string | null; last_name?: string | null; email: string | null; phone: string | null; notes: string | null; created_at: string; status?: string; customer_type?: string; business_name?: string | null; }
interface ContactData { id: string; customer_id: string; name: string; phone: string | null; email: string | null; role: string | null; sort_order: number; }
interface LocationData { id: string; name: string; address: string; city: string | null; state: string | null; zip: string | null; active: boolean; assigned_agent_id: string | null; day_of_week: number; visit_frequency: string; service_cost: number | null; gate_code?: string | null; pool_type?: string | null; pool_surface?: string | null; pool_size?: string | null; pet_info?: string | null; monthly_service_client: boolean; chemical_preferences?: string | null; service_notes?: string | null; notes?: string | null; }
interface VisitData { id: string; scheduled_date: string; status: string; visit_type: string; property_id: string; agent_id: string; locations: { name: string; address: string } | null; }


const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FREQ_LABELS: Record<string, string> = { weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly" };

function CustomerBillingTab({ customerId }: { customerId: string }) {
  const { toast } = useToast();
  const { data: invoices = [], isLoading, refetch } = useQuery({
    queryKey: ["customer-invoices", customerId],
    queryFn: async () => {
      const { data, error } = await supabase.from("invoices").select("id, invoice_number, description, status, created_at, amount_due, amount_paid, paid_at").eq("customer_id", customerId).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!customerId,
    staleTime: 1000 * 60 * 5,
  });

  const handleAction = async (invoiceId: string, action: "finalize" | "sync" | "void") => {
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", { body: { action, invoice_id: invoiceId } });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast({ title: action === "finalize" ? "Invoice sent" : action === "sync" ? "Status synced" : "Invoice voided" });
      refetch();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const STATUS_COLORS: Record<string, string> = {
    draft: "bg-muted text-muted-foreground", sent: "bg-primary/10 text-primary", open: "bg-primary/10 text-primary", paid: "bg-emerald-500/10 text-emerald-600", void: "bg-destructive/10 text-destructive",
  };

  if (isLoading) return <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-3 p-3 pb-20">
      {invoices.length === 0 ? (
        <div className="py-8 text-center">
          <DollarSign className="h-8 w-8 text-muted-foreground/30 mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">No invoices for this customer</p>
        </div>
      ) : (
        invoices.map((inv: any) => (
          <div key={inv.id} className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-start justify-between mb-2">
              <div>
                {inv.description && <p className="text-sm font-medium text-card-foreground">{inv.description}</p>}
                <p className="text-xs text-muted-foreground">{format(new Date(inv.created_at), "MMM d, yyyy")}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm text-foreground">{formatCents(inv.amount_due)}</span>
                <Badge className={STATUS_COLORS[inv.status] || ""}>{inv.status}</Badge>
              </div>
            </div>
            {inv.amount_paid > 0 && <p className="text-xs text-emerald-600">Paid: {formatCents(inv.amount_paid)}</p>}
            <div className="flex gap-2 mt-2">
              {inv.status === "draft" && (
                <Button size="sm" variant="outline" onClick={() => handleAction(inv.id, "finalize")} className="gap-1 text-xs"><Send className="h-3 w-3" /> Send</Button>
              )}
              {["sent", "open"].includes(inv.status) && (
                <>
                  <Button size="sm" variant="outline" onClick={() => handleAction(inv.id, "sync")} className="gap-1 text-xs"><RefreshCw className="h-3 w-3" /> Sync</Button>
                  <Button size="sm" variant="outline" onClick={() => handleAction(inv.id, "void")} className="gap-1 text-xs text-destructive"><Ban className="h-3 w-3" /> Void</Button>
                </>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export default function CustomerDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isAdmin, isManager } = useAuth();
  const canEdit = isAdmin || isManager;
  const { toast } = useToast();
  const [customer, setCustomer] = useState<CustomerData | null>(null);
  const [locations, setLocations] = useState<LocationData[]>([]);
  const [recentVisits, setRecentVisits] = useState<VisitData[]>([]);
  const [techNames, setTechNames] = useState<Record<string, string>>({});
  const [additionalContacts, setAdditionalContacts] = useState<ContactData[]>([]);
  const [loading, setLoading] = useState(true);
  const [showEdit, setShowEdit] = useState(false);
  const [editForm, setEditForm] = useState({ first_name: "", last_name: "", email: "", phone: "", notes: "", address: "", city: "", state: "", zip: "", customer_type: "residential", business_name: "" });
  const [editContacts, setEditContacts] = useState<{ id?: string; name: string; phone: string; email: string; role: string }[]>([]);
  const [showLocDialog, setShowLocDialog] = useState(false);
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [locForm, setLocForm] = useState({ name: "", address: "", city: "", state: "", zip: "", gate_code: "", pool_size: "", pool_type: "", pool_surface: "", pet_info: "", service_cost: "", service_notes: "", notes: "", monthly_service_client: true, agent_id: "", day_of_week: "1", visit_frequency: "weekly_maintenance" });
  const [showRouteDialog, setShowRouteDialog] = useState(false);
  const [routeLocId, setRouteLocId] = useState("");
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [routeForm, setRouteForm] = useState({ agent_id: "", day_of_week: "1", visit_frequency: "weekly_maintenance" });
  const [allTechs, setAllTechs] = useState<{ user_id: string; full_name: string }[]>([]);
  const [fabOpen, setFabOpen] = useState(false);

  useEffect(() => { if (id) loadData(); }, [id]);

  // Auto-open the add-pool dialog when arriving from lead conversion (?addPool=1)
  useEffect(() => {
    if (loading) return;
    if (searchParams.get("addPool") !== "1") return;
    if (locations.length > 0) {
      // Already has a pool — drop the flag silently.
      searchParams.delete("addPool");
      setSearchParams(searchParams, { replace: true });
      return;
    }
    setEditingLocId(null);
    setLocForm({
      name: "Main Pool",
      address: (customer as any)?.address || "",
      city: (customer as any)?.city || "",
      state: (customer as any)?.state || "",
      zip: (customer as any)?.zip || "",
      gate_code: "", pool_size: "", pool_type: "", pool_surface: "", pet_info: "",
      service_cost: "", service_notes: "", notes: "",
      monthly_service_client: true, agent_id: "", day_of_week: "1", visit_frequency: "weekly_maintenance",
    });
    setShowLocDialog(true);
    searchParams.delete("addPool");
    setSearchParams(searchParams, { replace: true });
  }, [loading, locations.length, searchParams, customer]);
  const { data: profilesData = [] } = useQuery({
    queryKey: ["profiles-basic"],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("user_id, full_name").order("full_name");
      return data || [];
    },
    staleTime: 1000 * 60 * 5,
  });
  useEffect(() => {
    setAllTechs(profilesData as any);
  }, [profilesData]);

  const loadData = async () => {
    setLoading(true);
    const [custRes, locRes, contactsRes] = await Promise.all([
      supabase.from("customers").select("*").eq("id", id!).single(),
      supabase.from("locations").select("id, name, address, city, state, zip, active, assigned_agent_id, day_of_week, visit_frequency, service_cost, gate_code, pool_type, pool_surface, pool_size, pet_info, monthly_service_client, chemical_preferences, service_notes, notes").eq("customer_id", id!).order("name"),
      supabase.from("customer_contacts").select("*").eq("customer_id", id!).order("sort_order"),
    ]);
    if (custRes.data) setCustomer(custRes.data as unknown as CustomerData);
    const locs = (locRes.data || []) as unknown as LocationData[];
    setLocations(locs);
    setAdditionalContacts((contactsRes.data || []) as unknown as ContactData[]);

    const locIds = locs.map(l => l.id);
    if (locIds.length > 0) {
      const { data: visits } = await supabase.from("visits").select("id, scheduled_date, status, visit_type, property_id, agent_id, locations(name, address)").in("property_id", locIds).order("scheduled_date", { ascending: false }).limit(20);
      setRecentVisits((visits || []) as unknown as VisitData[]);
    }

    const agentIds = new Set(locs.map(l => l.assigned_agent_id).filter(Boolean) as string[]);
    if (agentIds.size > 0) {
      const map: Record<string, string> = {};
      (profilesData as any[]).forEach((p: any) => { if (agentIds.has(p.user_id)) map[p.user_id] = p.full_name; });
      setTechNames(map);
    }
    setLoading(false);
  };

  const openEdit = () => {
    if (!customer) return;
    const loc = locations[0];
    // Fall back to splitting `name` if first/last weren't backfilled yet.
    const parts = (customer.name || "").trim().split(/\s+/);
    const fallbackFirst = parts[0] || "";
    const fallbackLast = parts.length > 1 ? parts[parts.length - 1] : "";
    setEditForm({
      first_name: customer.first_name || fallbackFirst,
      last_name: customer.last_name || fallbackLast,
      email: customer.email || "", phone: customer.phone || "", notes: customer.notes || "",
      address: loc?.address || "", city: loc?.city || "", state: loc?.state || "", zip: loc?.zip || "",
      customer_type: customer.customer_type || "residential",
      business_name: customer.business_name || "",
    });
    setEditContacts(additionalContacts.map(c => ({ id: c.id, name: c.name, phone: c.phone || "", email: c.email || "", role: c.role || "Contact" })));
    setShowEdit(true);
  };

  const saveEdit = async () => {
    if (!customer) return;
    const isCommercial = editForm.customer_type === "commercial";
    const first = editForm.first_name.trim();
    const last = editForm.last_name.trim();
    if (isCommercial) {
      if (!editForm.business_name.trim()) { toast({ title: "Business Name is required", variant: "destructive" }); return; }
    } else if (!first && !last) {
      toast({ title: "First or Last Name is required", variant: "destructive" }); return;
    }
    if (!editForm.email.trim()) { toast({ title: "Email is required", variant: "destructive" }); return; }
    if (!editForm.phone.trim()) { toast({ title: "Phone is required", variant: "destructive" }); return; }
    const addrError = validateAddressParts({ address: editForm.address, state: editForm.state, zip: editForm.zip });
    if (addrError) { toast({ title: "Check the address", description: addrError, variant: "destructive" }); return; }
    const derivedName = isCommercial
      ? editForm.business_name.trim()
      : `${first} ${last}`.replace(/\s+/g, " ").trim();
    const { error } = await supabase.from("customers").update({
      // `name` is auto-synced by the DB trigger, but we send it so older code paths stay consistent.
      name: derivedName,
      first_name: isCommercial ? null : (first || null),
      last_name: isCommercial ? null : (last || null),
      email: editForm.email || null, phone: editForm.phone || null, notes: editForm.notes || null,
      customer_type: editForm.customer_type,
      business_name: isCommercial ? (editForm.business_name || null) : null,
    } as any).eq("id", customer.id);
    if (error) {
      toast({ title: isDuplicateEmailError(error) ? "Duplicate email" : "Error", description: isDuplicateEmailError(error) ? DUPLICATE_EMAIL_MESSAGE : error.message, variant: "destructive" });
      return;
    }
    const loc = locations[0];
    if (loc) {
      await supabase.from("locations").update({ address: editForm.address, city: editForm.city || null, state: normalizeState(editForm.state) || null, zip: editForm.zip || null }).eq("id", loc.id);
    }
    // Save additional contacts
    const existingIds = additionalContacts.map(c => c.id);
    const editIds = editContacts.filter(c => c.id).map(c => c.id!);
    const toDelete = existingIds.filter(eid => !editIds.includes(eid));
    if (toDelete.length > 0) await supabase.from("customer_contacts").delete().in("id", toDelete);
    for (let i = 0; i < editContacts.length; i++) {
      const c = editContacts[i];
      const payload = { name: c.name, phone: c.phone || null, email: c.email || null, role: c.role || "Contact", sort_order: i };
      if (c.id) {
        await supabase.from("customer_contacts").update(payload as any).eq("id", c.id);
      } else {
        await supabase.from("customer_contacts").insert({ customer_id: customer.id, ...payload } as any);
      }
    }
    toast({ title: "Customer updated" });
    logActivity({ action: "updated", entityType: "customer", entityId: id!, entityLabel: derivedName });
    setShowEdit(false);
    loadData();
  };

  const openAddLocation = () => {
    setEditingLocId(null);
    setLocForm({ name: "", address: "", city: "", state: "", zip: "", gate_code: "", pool_size: "", pool_type: "", pool_surface: "", pet_info: "", service_cost: "", service_notes: "", notes: "", monthly_service_client: true, agent_id: "", day_of_week: "1", visit_frequency: "weekly_maintenance" });
    setShowLocDialog(true);
  };

  const openEditLocation = (loc: LocationData) => {
    setEditingLocId(loc.id);
    setLocForm({
      name: loc.name, address: loc.address, city: loc.city || "", state: loc.state || "", zip: loc.zip || "",
      gate_code: loc.gate_code || "", pool_size: loc.pool_size || "", pool_type: loc.pool_type || "",
      pool_surface: loc.pool_surface || "", pet_info: loc.pet_info || "",
      // service_cost is stored in cents — the input is dollars.
      service_cost: loc.service_cost ? (Number(loc.service_cost) / 100).toFixed(2) : "", service_notes: loc.service_notes || "",
      notes: loc.notes || "", monthly_service_client: loc.monthly_service_client,
      agent_id: loc.assigned_agent_id || "", day_of_week: String(loc.day_of_week ?? 1), visit_frequency: loc.visit_frequency || "weekly_maintenance",
    });
    setShowLocDialog(true);
  };

  const saveLocation = async () => {
    if (!locForm.name || !locForm.address) { toast({ title: "Name and address are required", variant: "destructive" }); return; }
    const locAddrError = validateAddressParts({ address: locForm.address, state: locForm.state, zip: locForm.zip });
    if (locAddrError) { toast({ title: "Check the address", description: locAddrError, variant: "destructive" }); return; }
    const locationPayload = {
      name: locForm.name, address: locForm.address, city: locForm.city || null, state: normalizeState(locForm.state) || null, zip: locForm.zip || null,
      gate_code: locForm.gate_code || null, pool_size: locForm.pool_size || null, pool_type: locForm.pool_type || null,
      pool_surface: locForm.pool_surface || null, pet_info: locForm.pet_info || null,
      // service_cost is stored in cents — convert dollars → cents on save.
      service_cost: locForm.service_cost ? Math.round(parseFloat(locForm.service_cost) * 100) : null, service_notes: locForm.service_notes || null,
      notes: locForm.notes || null, monthly_service_client: locForm.monthly_service_client,
      assigned_agent_id: locForm.agent_id || null, day_of_week: parseInt(locForm.day_of_week), visit_frequency: locForm.visit_frequency as any,
    };
    if (editingLocId) {
      const { error } = await supabase.from("locations").update(locationPayload).eq("id", editingLocId);
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
      toast({ title: "Location updated" });
    } else {
      const { error } = await supabase.from("locations").insert({ customer_id: id!, ...locationPayload });
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
      toast({ title: "Location added" });
    }
    setShowLocDialog(false);
    loadData();
  };

  const openRouteAssignment = () => {
    const unassigned = locations.filter(l => !l.assigned_agent_id);
    setRouteLocId(unassigned[0]?.id || locations[0]?.id || "");
    setRouteForm({ agent_id: "", day_of_week: "1", visit_frequency: "weekly_maintenance" });
    setShowRouteDialog(true);
  };

  const saveRouteAssignment = async () => {
    if (!routeLocId || !routeForm.agent_id) { toast({ title: "Select a location and technician", variant: "destructive" }); return; }
    const dayNum = parseInt(routeForm.day_of_week);
    const { data: existing } = await supabase.from("locations").select("id").eq("id", routeLocId).eq("day_of_week", dayNum).eq("assigned_agent_id", routeForm.agent_id).maybeSingle();
    if (existing) { toast({ title: "Duplicate assignment", description: "This location is already assigned to this technician on this day.", variant: "destructive" }); return; }
    const { error } = await supabase.from("locations").update({ assigned_agent_id: routeForm.agent_id, day_of_week: dayNum, visit_frequency: routeForm.visit_frequency as any }).eq("id", routeLocId);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Route assignment saved" });
    setShowRouteDialog(false);
    loadData();
  };

  const { data: customFields = [] } = useQuery({
    queryKey: ["custom-field-defs-customer"],
    queryFn: async () => { const { data } = await supabase.from("custom_field_definitions").select("id, display_name, field_type").eq("entity_type", "customer").eq("is_active", true).order("sort_order"); return data || []; },
    staleTime: 1000 * 60 * 5,
  });

  const { data: customFieldValues = [] } = useQuery({
    queryKey: ["custom-field-values-customer", id],
    queryFn: async () => { if (!id) return []; const { data } = await supabase.from("custom_field_values").select("field_id, entity_id, value_text, value_number, value_boolean, value_date, value_datetime, value_json").eq("entity_id", id!); return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: locationCustomFields = [] } = useQuery({
    queryKey: ["custom-field-defs-location"],
    queryFn: async () => { const { data } = await supabase.from("custom_field_definitions").select("id, display_name, field_type").eq("entity_type", "location").eq("is_active", true).order("sort_order"); return data || []; },
    staleTime: 1000 * 60 * 5,
  });

  const locIds = useMemo(() => locations.map(l => l.id), [locations]);
  const { data: locationFieldValues = [] } = useQuery({
    queryKey: ["custom-field-values-locations", locIds],
    queryFn: async () => { if (locIds.length === 0) return []; const { data } = await supabase.from("custom_field_values").select("field_id, entity_id, value_text, value_number, value_boolean, value_date, value_datetime, value_json").in("entity_id", locIds); return data || []; },
    enabled: locIds.length > 0,
    staleTime: 1000 * 60 * 5,
  });

  const { data: invoices = [] } = useQuery({
    queryKey: ["customer-invoices-sidebar", id],
    queryFn: async () => { const { data } = await supabase.from("invoices").select("id, invoice_number, description, status, created_at, amount_due, amount_paid, paid_at").eq("customer_id", id!).order("created_at", { ascending: false }).limit(10); return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: quotes = [] } = useQuery({
    queryKey: ["customer-quotes-sidebar", id],
    queryFn: async () => { const { data } = await supabase.from("quotes").select("id, subject, status, created_at, amount_total").eq("customer_id", id!).order("created_at", { ascending: false }).limit(10); return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: jobs = [] } = useQuery({
    queryKey: ["customer-jobs-sidebar", id],
    queryFn: async () => { const { data } = await supabase.from("jobs").select("id, title, status, scheduled_date, created_at, estimated_cost, assigned_agent_id").eq("customer_id", id!).is("deleted_at", null).order("created_at", { ascending: false }).limit(10); return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: requests = [] } = useQuery({
    queryKey: ["customer-requests-sidebar", id],
    queryFn: async () => { const { data } = await supabase.from("requests").select("id, title, status, requested_date, created_at").eq("customer_id", id!).order("created_at", { ascending: false }).limit(10); return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  if (loading) return <div className="flex items-center justify-center min-h-[400px]"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (!customer) return <div className="p-4"><p className="text-muted-foreground">Customer not found</p></div>;

  const primaryLoc = locations[0];
  const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;

  const getFieldValue = (fieldId: string, entityId: string, values: any[]) => {
    const val = values.find((v: any) => v.field_id === fieldId && v.entity_id === entityId);
    if (!val) return null;
    return val.value_text || val.value_number || val.value_boolean?.toString() || val.value_date || val.value_datetime || (val.value_json ? JSON.stringify(val.value_json) : null);
  };

  const STATUS_BADGE: Record<string, string> = {
    draft: "bg-muted text-muted-foreground",
    sent: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
    open: "bg-primary/10 text-primary",
    paid: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
    void: "bg-destructive/10 text-destructive",
    approved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
    converted: "bg-primary/10 text-primary",
    rejected: "bg-destructive/10 text-destructive",
    pending: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
    scheduled: "bg-primary/10 text-primary",
    in_progress: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
    completed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
    cancelled: "bg-muted text-muted-foreground",
    new: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
    assessment_complete: "bg-primary/10 text-primary",
    overdue: "bg-destructive/10 text-destructive",
    unscheduled: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
    archived: "bg-muted text-muted-foreground",
  };

  const archiveCustomer = async () => {
    if (!customer) return;
    const { error } = await supabase.from("customers").update({ status: "archived" } as any).eq("id", customer.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    const locIds = locations.map(l => l.id);
    if (locIds.length > 0) {
      await supabase.from("locations").update({ active: false }).in("id", locIds);
      const today = new Date().toISOString().split("T")[0];
      await supabase.from("visits").delete().in("property_id", locIds).gte("scheduled_date", today).in("status", ["scheduled"]);
    }
    toast({ title: "Customer archived" }); navigate("/customers");
  };

  const activateCustomer = async () => {
    if (!customer) return;
    const { error } = await supabase.from("customers").update({ status: "active" } as any).eq("id", customer.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Client activated" });
    loadData();
  };

  const deleteCustomer = async () => {
    if (!customer) return;
    const { error } = await supabase.from("customers").delete().eq("id", customer.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    setDeleteDialog(false);
    toast({ title: "Client deleted" });
    navigate("/customers");
  };

  const isArchived = (customer as any)?.status === "archived";

  // Build "Active Work" — all recent records merged
  const activeWork = [
    ...quotes.map((q: any) => ({ type: "quote" as const, id: q.id, title: q.subject || "Quote", status: q.status, date: q.created_at, amount: q.amount_total, location: null })),
    ...invoices
      .filter((inv: any) => inv.status !== "void")
      .map((inv: any) => ({ type: "invoice" as const, id: inv.id, title: inv.description || `Invoice #${inv.invoice_number}`, status: inv.status, date: inv.created_at, amount: inv.amount_due, location: null })),
    ...requests.map((r: any) => ({ type: "request" as const, id: r.id, title: r.title || "Work Order", status: r.status, date: r.requested_date || r.created_at, amount: null, location: null })),
    ...jobs.map((j: any) => ({ type: "job" as const, id: j.id, title: j.title, status: j.status, date: j.scheduled_date || j.created_at, amount: j.estimated_cost ? j.estimated_cost * 100 : null, location: null })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // Monthly pool fee = sum of all location service costs
  // service_cost is stored in cents — display in dollars.
  const monthlyPoolFee = locations.reduce((sum, loc) => sum + (loc.service_cost ? Number(loc.service_cost) / 100 : 0), 0);

  // Schedule: group visits
  const now = new Date();
  const unscheduledVisits = recentVisits.filter(v => v.status === "scheduled" && new Date(v.scheduled_date) >= now);
  const overdueVisits = recentVisits.filter(v => v.status === "scheduled" && new Date(v.scheduled_date) < now);
  const completedVisits = recentVisits.filter(v => v.status === "completed");

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader title={customer.name} subtitle={primaryLoc?.address} showBack />

      <div className="p-4 pb-24 max-w-6xl mx-auto">
        {/* Desktop-only Customer Name Header */}
        <div className="hidden sm:flex items-start gap-3 mb-6">
          <div className="h-12 w-12 rounded-full bg-muted flex items-center justify-center shrink-0">
            <User className="h-6 w-6 text-muted-foreground" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold text-foreground truncate">{customer.name}</h1>
            <p className="text-sm text-muted-foreground">Customer since {format(new Date(customer.created_at), "MMM yyyy")}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {canEdit && (
              <Button variant="outline" size="sm" onClick={openEdit} className="gap-1.5">
                <Pencil className="h-3.5 w-3.5" /> Edit
              </Button>
            )}
            {canEdit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <MoreHorizontal className="h-4 w-4" /> More Actions
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Create new…</DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => navigate(`/requests/new?customer=${id}`)}>
                    <FileText className="h-4 w-4 mr-2 text-primary" /> Request
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(`/quotes/new?customer=${id}`)}>
                    <FileQuestion className="h-4 w-4 mr-2 text-primary" /> Quote
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(`/jobs/new?customer=${id}`)}>
                    <Wrench className="h-4 w-4 mr-2 text-primary" /> Job
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(`/invoices/new?customer=${id}`)}>
                    <Receipt className="h-4 w-4 mr-2 text-primary" /> Invoice
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(`/payments?customer=${id}`)}>
                    <CreditCard className="h-4 w-4 mr-2 text-primary" /> Collect Payment
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(`/tasks?customer=${id}`)}>
                    <StickyNote className="h-4 w-4 mr-2 text-primary" /> Task
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={openAddLocation}>
                    <Home className="h-4 w-4 mr-2 text-primary" /> Property
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {isArchived ? (
                    <>
                      <DropdownMenuItem className="text-emerald-600 focus:text-emerald-600" onClick={activateCustomer}>
                        <Archive className="h-4 w-4 mr-2" /> Activate Client
                      </DropdownMenuItem>
                      {isAdmin && (
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleteDialog(true)}>
                          <Trash2 className="h-4 w-4 mr-2" /> Delete Client
                        </DropdownMenuItem>
                      )}
                    </>
                  ) : (
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={archiveCustomer}>
                      <Archive className="h-4 w-4 mr-2" /> Archive Client
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>

        {/* Two-column layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2 sm:gap-6">
          {/* LEFT COLUMN — Contacts, Properties, Overview, Schedule */}
          <div className="lg:col-span-2 space-y-2 sm:space-y-6">
            {/* Mobile inline tags — shown above Contacts */}
            {customer.notes && customer.notes.includes("#") && (
              <div className="sm:hidden flex flex-wrap gap-1.5">
                {customer.notes.match(/#\w+/g)?.map((tag, i) => (
                  <span key={i} className="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-primary/10 text-primary">
                    🏷️ {tag.replace("#", "")}
                  </span>
                ))}
              </div>
            )}

            {/* Contacts Section — responsive */}
            <div className="rounded-2xl border border-border bg-card">
              <div className="flex items-center justify-between p-4 pb-3">
                <h2 className="text-lg font-bold text-foreground">Contacts</h2>
                {customer.customer_type === "commercial" && customer.business_name && (
                  <Badge variant="outline" className="ml-2 text-xs">🏢 {customer.business_name}</Badge>
                )}
                <div className="flex items-center gap-1">
                  {canEdit && (
                    <button onClick={openEdit} className="p-1.5 rounded hover:bg-muted text-muted-foreground shrink-0 sm:hidden">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {canEdit && (
                    <div className="sm:hidden">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className="p-1.5 rounded hover:bg-muted text-muted-foreground">
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                          <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Create new…</DropdownMenuLabel>
                          <DropdownMenuItem onClick={() => navigate(`/requests/new?customer=${id}`)}>
                            <FileText className="h-4 w-4 mr-2 text-primary" /> Request
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => navigate(`/quotes/new?customer=${id}`)}>
                            <FileQuestion className="h-4 w-4 mr-2 text-primary" /> Quote
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => navigate(`/jobs/new?customer=${id}`)}>
                            <Wrench className="h-4 w-4 mr-2 text-primary" /> Job
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => navigate(`/invoices/new?customer=${id}`)}>
                            <Receipt className="h-4 w-4 mr-2 text-primary" /> Invoice
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onClick={openAddLocation}>
                            <Home className="h-4 w-4 mr-2 text-primary" /> Property
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {isArchived ? (
                    <>
                      <DropdownMenuItem className="text-emerald-600 focus:text-emerald-600" onClick={activateCustomer}>
                        <Archive className="h-4 w-4 mr-2" /> Activate Client
                      </DropdownMenuItem>
                      {isAdmin && (
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleteDialog(true)}>
                          <Trash2 className="h-4 w-4 mr-2" /> Delete Client
                        </DropdownMenuItem>
                      )}
                    </>
                  ) : (
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={archiveCustomer}>
                      <Archive className="h-4 w-4 mr-2" /> Archive Client
                    </DropdownMenuItem>
                  )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </div>
              </div>
              {/* Mobile card layout */}
              <div className="sm:hidden border-t border-border px-4 py-2 space-y-0.5">
                <p className="text-sm font-medium text-foreground">{customer.name}</p>
                <Badge variant="secondary" className="text-[10px]">Primary</Badge>
                {customer.phone && (
                  <div className="flex items-center gap-2 mt-1">
                    <a
                      href={`openphone://dial?number=${encodeURIComponent(customer.phone)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-primary/10 text-primary text-xs font-medium"
                    >
                      <Phone className="h-3.5 w-3.5" /> {customer.phone}
                    </a>
                    <button
                      onClick={() => { navigator.clipboard.writeText(customer.phone!); toast({ title: "Phone copied" }); }}
                      className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                    </button>
                  </div>
                )}
                {customer.email && (
                  <a href={`mailto:${customer.email}`} className="flex items-center gap-1.5 text-xs text-primary mt-1">
                    <Mail className="h-3.5 w-3.5" /> {customer.email}
                  </a>
                )}
                <div className="flex justify-between items-center pt-1.5 mt-1.5 border-t border-border">
                  <span className="text-xs text-muted-foreground">Monthly Pool Fee</span>
                  <span className="text-xs font-medium text-foreground">{monthlyPoolFee > 0 ? `$${monthlyPoolFee.toFixed(2)}` : "$0"}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-muted-foreground">Autopay</span>
                  <span className="text-xs font-medium text-foreground">No</span>
                </div>
              </div>
              {/* Mobile additional contacts */}
              {additionalContacts.map((c) => (
                <div key={c.id} className="sm:hidden border-t border-border px-4 py-2 space-y-0.5">
                  <p className="text-sm font-medium text-foreground">{c.name}</p>
                  <Badge variant="secondary" className="text-[10px]">{c.role || "Contact"}</Badge>
                  {c.phone && (
                    <div className="flex items-center gap-2 mt-1">
                      <a href={`openphone://dial?number=${encodeURIComponent(c.phone)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-primary/10 text-primary text-xs font-medium">
                        <Phone className="h-3.5 w-3.5" /> {c.phone}
                      </a>
                    </div>
                  )}
                  {c.email && (
                    <a href={`mailto:${c.email}`} className="flex items-center gap-1.5 text-xs text-primary mt-1">
                      <Mail className="h-3.5 w-3.5" /> {c.email}
                    </a>
                  )}
                </div>
              ))}
              {/* Desktop table layout */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-t border-border">
                      <th className="text-left font-normal text-muted-foreground px-4 py-2">Name</th>
                      <th className="text-left font-normal text-muted-foreground px-4 py-2">Role</th>
                      <th className="text-left font-normal text-muted-foreground px-4 py-2">Phone</th>
                      <th className="text-left font-normal text-muted-foreground px-4 py-2">Email</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-border">
                      <td className="px-4 py-3 text-foreground font-medium">{customer.name}</td>
                      <td className="px-4 py-3 text-foreground">Primary</td>
                      <td className="px-4 py-3">
                        {customer.phone ? (
                          <span className="flex items-center gap-1.5">
                            <a href={`openphone://dial?number=${encodeURIComponent(customer.phone)}`} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{customer.phone}</a>
                            <button
                              onClick={() => { navigator.clipboard.writeText(customer.phone!); toast({ title: "Phone number copied" }); }}
                              className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                              title="Copy number"
                            >
                              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                            </button>
                          </span>
                        ) : "—"}
                      </td>
                      <td className="px-4 py-3">
                        {customer.email ? <a href={`mailto:${customer.email}`} className="text-primary hover:underline">{customer.email}</a> : "—"}
                      </td>
                    </tr>
                    {additionalContacts.map((c) => (
                      <tr key={c.id} className="border-t border-border">
                        <td className="px-4 py-3 text-foreground font-medium">{c.name}</td>
                        <td className="px-4 py-3 text-foreground">{c.role || "Contact"}</td>
                        <td className="px-4 py-3">{c.phone ? <a href={`openphone://dial?number=${encodeURIComponent(c.phone)}`} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{c.phone}</a> : "—"}</td>
                        <td className="px-4 py-3">{c.email ? <a href={`mailto:${c.email}`} className="text-primary hover:underline">{c.email}</a> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Properties — responsive */}
            <div className="rounded-2xl border border-border bg-card">
              <div className="flex items-center justify-between p-4 pb-3">
                <h2 className="text-lg font-bold text-foreground">Properties</h2>
                {canEdit && (
                  <Button variant="outline" size="sm" onClick={openAddLocation} className="gap-1.5">
                    <Plus className="h-3.5 w-3.5" /> New Property
                  </Button>
                )}
              </div>
              {/* Mobile card layout */}
              <div className="sm:hidden border-t border-border divide-y divide-border">
                {locations.map((loc) => (
                  <div key={loc.id} className="p-4 active:bg-muted/50 cursor-pointer" onClick={() => navigate(`/location/${loc.id}`)}>
                    <div className="flex items-start gap-3">
                      <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground">{loc.address}</p>
                        <p className="text-xs text-muted-foreground">{[loc.city, loc.state, loc.zip].filter(Boolean).join(", ") || "—"}</p>
                      </div>
                      <Badge variant={loc.active === false ? "secondary" : "default"} className="text-[10px] px-1.5 py-0 shrink-0">
                        {loc.active === false ? "Archived" : "Active"}
                      </Badge>
                      {canEdit && (
                        <button onClick={(e) => { e.stopPropagation(); openEditLocation(loc); }} className="p-1.5 rounded hover:bg-muted text-muted-foreground shrink-0">
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="mt-1.5 ml-7 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span className="flex items-center gap-1"><Users className="h-3 w-3" />{loc.assigned_agent_id ? (techNames[loc.assigned_agent_id] || "Assigned") : "Unassigned"}</span>
                      <span>{DAYS[loc.day_of_week] || "Unassigned"}</span>
                      <span>{FREQ_LABELS[loc.visit_frequency] || "Unassigned"}</span>
                    </div>
                  </div>
                ))}
                {locations.length === 0 && (
                  <p className="px-4 py-6 text-center text-sm text-muted-foreground">No properties yet</p>
                )}
              </div>
              {/* Desktop table */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                     <tr className="border-t border-border">
                       <th className="text-left font-normal text-muted-foreground px-4 py-2"></th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">Address</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">City</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">State</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">Zip</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">Technician</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">Day</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">Frequency</th>
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">Status</th>
                     </tr>
                   </thead>
                   <tbody>
                     {locations.map((loc) => (
                       <tr key={loc.id} className="border-t border-border hover:bg-muted/50 cursor-pointer" onClick={() => navigate(`/location/${loc.id}`)}>
                         <td className="px-4 py-3">
                           {canEdit && (
                             <button onClick={(e) => { e.stopPropagation(); openEditLocation(loc); }} className="text-muted-foreground hover:text-primary">
                               <Pencil className="h-3.5 w-3.5" />
                             </button>
                           )}
                         </td>
                         <td className="px-4 py-3 text-foreground">{loc.address}</td>
                         <td className="px-4 py-3 text-foreground">{loc.city || "—"}</td>
                         <td className="px-4 py-3 text-foreground">{loc.state || "—"}</td>
                         <td className="px-4 py-3 text-foreground">{loc.zip || "—"}</td>
                         <td className="px-4 py-3 text-foreground">{loc.assigned_agent_id ? (techNames[loc.assigned_agent_id] || "Assigned") : "Unassigned"}</td>
                         <td className="px-4 py-3 text-foreground">{DAYS[loc.day_of_week] || "Unassigned"}</td>
                         <td className="px-4 py-3 text-foreground">{FREQ_LABELS[loc.visit_frequency] || "Unassigned"}</td>
                         <td className="px-4 py-3">
                           <Badge variant={loc.active === false ? "secondary" : "default"} className="text-[10px] px-1.5 py-0">
                             {loc.active === false ? "Archived" : "Active"}
                           </Badge>
                         </td>
                       </tr>
                    ))}
                    {locations.length === 0 && (
                      <tr>
                       <td colSpan={9} className="px-4 py-6 text-center text-muted-foreground">No properties yet</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Customer custom fields */}
            {customFields.length > 0 && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-sm font-semibold text-foreground mb-3">Custom Fields</h3>
                {customFields.map((cf: any) => {
                  const val = getFieldValue(cf.id, id!, customFieldValues);
                  return (
                    <div key={cf.id} className="flex justify-between py-1.5 border-b border-border last:border-0">
                      <span className="text-sm text-muted-foreground">{cf.display_name}</span>
                      <span className="text-sm text-foreground font-medium">{val || "—"}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Overview — Active Work, Requests, Quotes, Jobs, Invoices */}
            <div className="rounded-2xl border border-border bg-card">
              <div className="flex items-center justify-between p-4 pb-3">
                <h2 className="text-lg font-bold text-foreground">Overview</h2>
                {canEdit && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" className="gap-1.5">
                        <Plus className="h-3.5 w-3.5" /> New <ChevronDown className="h-3 w-3 ml-0.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem onClick={() => navigate(`/quotes/new?customer=${id}`)}>
                        <FileQuestion className="h-4 w-4 mr-2 text-primary" /> Quote
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => navigate(`/jobs/new?customer=${id}`)}>
                        <Wrench className="h-4 w-4 mr-2 text-primary" /> Job
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => navigate(`/invoices/new?customer=${id}`)}>
                        <Receipt className="h-4 w-4 mr-2 text-primary" /> Invoice
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => navigate(`/tasks?customer=${id}`)}>
                        <StickyNote className="h-4 w-4 mr-2 text-primary" /> Task
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <Tabs defaultValue="open" className="px-4 pb-4">
                <TabsList className="w-full grid grid-cols-2 h-auto p-0 bg-transparent gap-0">
                  <TabsTrigger value="open" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent text-sm py-2">Open</TabsTrigger>
                  <TabsTrigger value="complete" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent text-sm py-2">Complete</TabsTrigger>
                </TabsList>

                <TabsContent value="open" className="mt-3 space-y-2">
                  {(() => {
                    const openItems = activeWork.filter(item => !["paid", "completed", "converted", "void", "cancelled", "archived"].includes(item.status));
                    if (openItems.length === 0) return <p className="text-sm text-muted-foreground text-center py-4">No open items</p>;
                    return openItems.map((item) => (
                      <div
                        key={`${item.type}-${item.id}`}
                        onClick={() => {
                          if (item.type === "quote") navigate(`/quotes/${item.id}`);
                          else if (item.type === "invoice") navigate(`/invoices/${item.id}`);
                          else if (item.type === "request") navigate(`/requests`);
                          else if (item.type === "job") navigate(`/jobs/${item.id}`);
                        }}
                        className="flex items-center justify-between py-2.5 border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 -mx-1 px-1 rounded"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground">{item.title}</p>
                          <div className="flex items-center gap-2 mt-0.5">
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 capitalize">{item.type}</Badge>
                            <Badge className={cn("text-[10px] px-1.5 py-0", STATUS_BADGE[item.status])}>{item.status}</Badge>
                            <span className="text-xs text-muted-foreground">{format(new Date(item.date), "MMM d, yyyy")}</span>
                          </div>
                        </div>
                        {item.amount != null && (
                          <span className="text-sm font-semibold text-foreground ml-3">{formatCents(item.amount)}</span>
                        )}
                      </div>
                    ));
                  })()}
                </TabsContent>

                <TabsContent value="complete" className="mt-3 space-y-2">
                  {(() => {
                    const doneItems = activeWork.filter(item => ["paid", "completed", "converted", "void", "cancelled", "archived"].includes(item.status));
                    if (doneItems.length === 0) return <p className="text-sm text-muted-foreground text-center py-4">No completed items</p>;
                    return doneItems.map((item) => (
                      <div
                        key={`${item.type}-${item.id}`}
                        onClick={() => {
                          if (item.type === "quote") navigate(`/quotes/${item.id}`);
                          else if (item.type === "invoice") navigate(`/invoices/${item.id}`);
                          else if (item.type === "request") navigate(`/requests`);
                          else if (item.type === "job") navigate(`/jobs/${item.id}`);
                        }}
                        className="flex items-center justify-between py-2.5 border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 -mx-1 px-1 rounded"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground">{item.title}</p>
                          <div className="flex items-center gap-2 mt-0.5">
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 capitalize">{item.type}</Badge>
                            <Badge className={cn("text-[10px] px-1.5 py-0", STATUS_BADGE[item.status])}>{item.status}</Badge>
                            <span className="text-xs text-muted-foreground">{format(new Date(item.date), "MMM d, yyyy")}</span>
                          </div>
                        </div>
                        {item.amount != null && (
                          <span className="text-sm font-semibold text-foreground ml-3">{formatCents(item.amount)}</span>
                        )}
                      </div>
                    ));
                  })()}
                </TabsContent>
              </Tabs>
            </div>

            {/* Schedule Section — Jobber style */}
            <div className="hidden sm:block rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between p-4 pb-3">
                <h2 className="text-lg font-bold text-foreground">Schedule</h2>
                {canEdit && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" className="gap-1.5">
                        <Plus className="h-3.5 w-3.5" /> New <ChevronDown className="h-3 w-3 ml-0.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem onClick={() => navigate(`/jobs/new?customer=${id}`)}>
                        <Wrench className="h-4 w-4 mr-2 text-primary" /> Job
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={openRouteAssignment}>
                        <Navigation className="h-4 w-4 mr-2 text-primary" /> Route Assignment
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <div className="px-4 pb-4 space-y-4">
                {/* Unscheduled jobs */}
                {jobs.filter((j: any) => !j.scheduled_date && j.status !== "completed" && j.status !== "cancelled").length > 0 && (
                  <div>
                    <p className="text-sm font-semibold text-destructive mb-2">Unscheduled</p>
                    {jobs.filter((j: any) => !j.scheduled_date && j.status !== "completed" && j.status !== "cancelled").map((j: any) => (
                      <div key={j.id} className="flex items-center justify-between py-2 border-b border-border last:border-0">
                        <div className="flex items-center gap-3">
                          <div>
                            <p className="text-sm font-medium text-foreground">{j.title}</p>
                            <p className="text-xs text-muted-foreground">re: {customer.name}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-muted-foreground">Unscheduled</p>
                          <p className="text-xs text-muted-foreground">
                            {j.assigned_agent_id ? (techNames[j.assigned_agent_id] || "Assigned") : "Not assigned yet"}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Overdue visits */}
                {overdueVisits.length > 0 && (
                  <div>
                    <p className="text-sm font-semibold text-destructive mb-2">Overdue</p>
                    {overdueVisits.map((v) => (
                      <div key={v.id} onClick={() => navigate(`/visit/${v.id}`)} className="flex items-center justify-between py-2 border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 -mx-1 px-1 rounded">
                        <div>
                          <p className="text-sm font-medium text-foreground">{v.locations?.name || "Pool Service"}</p>
                          <p className="text-xs text-muted-foreground">re: {customer.name}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-destructive font-medium">{format(new Date(v.scheduled_date), "MMM d, yyyy")}</p>
                          <p className="text-xs text-muted-foreground">{techNames[v.agent_id] ? `Assigned to ${techNames[v.agent_id]}` : "Assigned"}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Upcoming */}
                {unscheduledVisits.length > 0 && (
                  <div>
                    <p className="text-sm font-semibold text-foreground mb-2">Upcoming</p>
                    {unscheduledVisits.slice(0, 5).map((v) => (
                      <div key={v.id} onClick={() => navigate(`/visit/${v.id}`)} className="flex items-center justify-between py-2 border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 -mx-1 px-1 rounded">
                        <div>
                          <p className="text-sm font-medium text-foreground">{v.locations?.name || "Pool Service"}</p>
                          <p className="text-xs text-muted-foreground">re: {customer.name}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-foreground">{format(new Date(v.scheduled_date), "MMM d, yyyy")}</p>
                          <p className="text-xs text-muted-foreground">{techNames[v.agent_id] ? `Assigned to ${techNames[v.agent_id]}` : "Assigned"}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Completed */}
                {completedVisits.length > 0 && (
                  <div>
                    <p className="text-sm font-semibold text-muted-foreground mb-2">Completed</p>
                    {completedVisits.slice(0, 5).map((v) => (
                      <div key={v.id} onClick={() => navigate(`/visit/${v.id}`)} className="flex items-center justify-between py-2 border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 -mx-1 px-1 rounded">
                        <div>
                          <p className="text-sm font-medium text-foreground">{v.locations?.name || "Pool Service"}</p>
                          <p className="text-xs text-muted-foreground">re: {customer.name}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-muted-foreground">{format(new Date(v.scheduled_date), "MMM d, yyyy")}</p>
                          <p className="text-xs text-muted-foreground">{techNames[v.agent_id] ? `Completed by ${techNames[v.agent_id]}` : "Completed"}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {recentVisits.length === 0 && jobs.filter((j: any) => !j.scheduled_date && j.status !== "completed" && j.status !== "cancelled").length === 0 && (
                  <p className="text-sm text-muted-foreground text-center py-4">No schedule items</p>
                )}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN — Contact info, Tags, Comms, Billing, Payment Methods, Notes */}
          <div className="space-y-2 sm:space-y-6">

            {/* Tags — desktop only */}
            <div className="hidden sm:block rounded-xl border border-border bg-card p-4">
              <h2 className="text-lg font-bold text-foreground mb-3">Tags</h2>
              <p className="text-sm text-muted-foreground">This client has no tags</p>
            </div>

            {/* Last Communication */}
            {customer.phone && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h2 className="text-lg font-bold text-foreground mb-3">Last client communication</h2>
                <CommsTab phone={customer.phone} />
              </div>
            )}

            {/* Billing History — Jobber-style */}
            {canEdit && (
              <div className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-lg font-bold text-foreground">Billing history</h2>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" className="gap-1">New <ChevronDown className="h-3 w-3" /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => navigate(`/invoices/new?customer=${customer.id}`)}>
                        <Receipt className="h-4 w-4 mr-2" /> Invoice
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => navigate(`/quotes/new?customer=${customer.id}`)}>
                        <FileQuestion className="h-4 w-4 mr-2" /> Quote
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {invoices.length === 0 ? (
                  <div className="text-center py-4">
                    <MessageCircle className="h-8 w-8 text-muted-foreground/30 mx-auto mb-2" />
                    <p className="text-sm font-medium text-foreground">No billing history</p>
                    <p className="text-xs text-muted-foreground">This client hasn't been billed yet</p>
                  </div>
                ) : (
                  <div className="space-y-0">
                    {(() => {
                      const entries: { date: Date; type: "invoice" | "payment"; description: string; amount: number; status?: string }[] = [];
                      for (const inv of invoices) {
                        entries.push({ date: new Date(inv.created_at), type: "invoice", description: inv.description || `Invoice #${inv.invoice_number}`, amount: inv.amount_due, status: inv.status });
                        if (inv.amount_paid > 0 && inv.status === "paid") {
                          entries.push({ date: new Date(inv.paid_at || inv.created_at), type: "payment", description: `Payment for ${inv.description || "invoice"}`, amount: -inv.amount_paid });
                        }
                      }
                      entries.sort((a, b) => b.date.getTime() - a.date.getTime());
                      return entries.slice(0, 6).map((entry, i) => (
                        <div key={i} className="flex items-start gap-3 py-3 border-b border-border last:border-0">
                          <div className={cn("h-9 w-9 rounded-lg flex items-center justify-center shrink-0", entry.type === "payment" ? "bg-amber-100 dark:bg-amber-900/30" : "bg-primary/10")}>
                            {entry.type === "payment" ? <Receipt className="h-4 w-4 text-amber-700 dark:text-amber-400" /> : <DollarSign className="h-4 w-4 text-primary" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs text-muted-foreground">{format(entry.date, "MMM d, yyyy")}</p>
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-medium text-foreground">{entry.description}</p>
                              {entry.status === "paid" && entry.type === "invoice" && <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> paid</span>}
                              {entry.status === "draft" && entry.type === "invoice" && <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">draft</span>}
                              {entry.status === "open" && entry.type === "invoice" && <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200">sent</span>}
                            </div>
                          </div>
                          <span className="text-sm font-semibold whitespace-nowrap text-foreground">
                            {entry.amount < 0 ? `-${formatCents(Math.abs(entry.amount))}` : formatCents(entry.amount)}
                          </span>
                        </div>
                      ));
                    })()}

                    {/* Current Balance bar */}
                    {(() => {
                      const balance = invoices.reduce((sum: number, inv: any) => {
                        if (inv.status === "void") return sum;
                        return sum + (inv.amount_due - inv.amount_paid);
                      }, 0);
                      const draftTotal = invoices.filter((inv: any) => inv.status === "draft").reduce((sum: number, inv: any) => sum + inv.amount_due, 0);
                      return (
                        <>
                          <div className={cn("flex justify-between py-2.5 px-3 rounded-lg mt-3", balance > 0 ? "bg-amber-50 dark:bg-amber-950" : "bg-emerald-50 dark:bg-emerald-950")}>
                            <span className="text-sm font-bold text-foreground">Current balance</span>
                            <span className="text-sm font-bold text-foreground">{formatCents(balance)}</span>
                          </div>
                          {draftTotal > 0 && (
                            <p className="text-xs text-muted-foreground mt-2">
                              A draft invoice worth <span className="font-semibold text-foreground">{formatCents(draftTotal)}</span> needs to be sent
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            {/* Payment Methods */}
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-bold text-foreground">Payment Methods</h2>
              </div>
              <p className="text-sm text-muted-foreground">No payment method saved on file for this client.</p>
            </div>

            {/* Internal Notes */}
            <div className="rounded-xl border border-border bg-card p-4">
              <h2 className="text-lg font-bold text-foreground mb-2">Internal notes</h2>
              <p className="text-xs text-muted-foreground mb-3">Internal notes will only be seen by your team</p>
              {customer.notes ? (
                <p className="text-sm text-foreground whitespace-pre-wrap">{customer.notes}</p>
              ) : (
                <div className="border border-border rounded-lg p-3">
                  <p className="text-sm text-muted-foreground">Note details</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Route Assignments — Full-width at bottom */}
        <div className="hidden sm:block mt-6 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-bold text-foreground">Route Assignments</h2>
            {canEdit && (
              <Button variant="outline" size="sm" onClick={openRouteAssignment} className="gap-1.5">
                <Plus className="h-3.5 w-3.5" /> Assign
              </Button>
            )}
          </div>
          {locations.filter(l => l.assigned_agent_id).length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">No route assignments yet</p>
          ) : (
            <div className="space-y-0">
              {locations.filter(l => l.assigned_agent_id).map((loc) => (
                <div key={loc.id} className="flex items-center justify-between py-2.5 border-b border-border last:border-0">
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                      <Navigation className="h-4 w-4 text-primary" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-foreground">{loc.name}</p>
                      <p className="text-xs text-muted-foreground">{loc.address}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-medium text-foreground">{techNames[loc.assigned_agent_id!] || "Unassigned"}</p>
                    <p className="text-xs text-muted-foreground">{DAYS[loc.day_of_week]} · {FREQ_LABELS[loc.visit_frequency] || loc.visit_frequency}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Edit Dialog */}
      <Dialog open={showEdit} onOpenChange={setShowEdit}>
        <DialogContent className="max-h-[85vh] flex flex-col" onPointerDownOutside={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>Edit Customer</DialogTitle><DialogDescription>Update customer info</DialogDescription></DialogHeader>
          <div className="space-y-3 py-2 overflow-y-auto flex-1 -mx-6 px-6" onTouchMove={(e) => e.stopPropagation()}>
            {/* Customer Type Toggle */}
            <div className="flex items-center justify-between rounded-lg border border-border p-3">
              <div>
                <Label className="text-sm font-medium">Commercial Client</Label>
                <p className="text-xs text-muted-foreground">Toggle for business accounts</p>
              </div>
              <Switch
                checked={editForm.customer_type === "commercial"}
                onCheckedChange={(checked) => setEditForm(f => ({ ...f, customer_type: checked ? "commercial" : "residential" }))}
              />
            </div>
            {/* Business Name — shown only for commercial */}
            {editForm.customer_type === "commercial" && (
              <div><Label>Business Name</Label><Input value={editForm.business_name} onChange={(e) => setEditForm(f => ({ ...f, business_name: e.target.value }))} placeholder="e.g. Sunset Pools Inc." /></div>
            )}
            <Separator />
            <p className="text-xs font-medium text-muted-foreground">Primary Contact</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>First Name {editForm.customer_type !== "commercial" && <span className="text-destructive">*</span>}</Label>
                <Input value={editForm.first_name} onChange={(e) => setEditForm(f => ({ ...f, first_name: e.target.value }))} placeholder="John" />
              </div>
              <div>
                <Label>Last Name {editForm.customer_type !== "commercial" && <span className="text-destructive">*</span>}</Label>
                <Input value={editForm.last_name} onChange={(e) => setEditForm(f => ({ ...f, last_name: e.target.value }))} placeholder="Smith" />
              </div>
            </div>
            <div><Label>Email *</Label><Input value={editForm.email} onChange={(e) => setEditForm(f => ({ ...f, email: e.target.value }))} required /></div>
            <div><Label>Phone *</Label><PhoneInput value={editForm.phone} onChange={(v) => setEditForm(f => ({ ...f, phone: v }))} /></div>
            <div><Label>Notes</Label><Input value={editForm.notes} onChange={(e) => setEditForm(f => ({ ...f, notes: e.target.value }))} /></div>

            {/* Additional Contacts */}
            <div className="pt-2 border-t border-border">
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-medium text-muted-foreground">Additional Contacts ({editContacts.length}/3)</p>
                {editContacts.length < 3 && (
                  <Button type="button" variant="outline" size="sm" className="gap-1 text-xs h-7" onClick={() => setEditContacts(prev => [...prev, { name: "", phone: "", email: "", role: "Contact" }])}>
                    <Plus className="h-3 w-3" /> Add Contact
                  </Button>
                )}
              </div>
              {editContacts.map((c, i) => (
                <div key={i} className="rounded-lg border border-border p-3 mb-2 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-foreground">Contact {i + 2}</p>
                    <Button type="button" variant="ghost" size="sm" className="h-6 w-6 p-0 text-destructive" onClick={() => setEditContacts(prev => prev.filter((_, idx) => idx !== i))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <div><Label className="text-xs">Name</Label><Input value={c.name} onChange={(e) => setEditContacts(prev => prev.map((cc, idx) => idx === i ? { ...cc, name: e.target.value } : cc))} placeholder="Contact name" /></div>
                  <div className="grid grid-cols-2 gap-2">
                    <div><Label className="text-xs">Phone</Label><PhoneInput value={c.phone} onChange={(v) => setEditContacts(prev => prev.map((cc, idx) => idx === i ? { ...cc, phone: v } : cc))} /></div>
                    <div><Label className="text-xs">Email</Label><Input value={c.email} onChange={(e) => setEditContacts(prev => prev.map((cc, idx) => idx === i ? { ...cc, email: e.target.value } : cc))} /></div>
                  </div>
                  <div><Label className="text-xs">Role</Label><Input value={c.role} onChange={(e) => setEditContacts(prev => prev.map((cc, idx) => idx === i ? { ...cc, role: e.target.value } : cc))} placeholder="e.g. Property Manager" /></div>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-border">
              <p className="text-xs font-medium text-muted-foreground mb-2">Billing Address</p>
              <div className="space-y-3">
                <div><Label>Address</Label><Input value={editForm.address} onChange={(e) => setEditForm(f => ({ ...f, address: e.target.value }))} /></div>
                <div className="grid grid-cols-3 gap-2">
                  <div><Label>City</Label><Input value={editForm.city} onChange={(e) => setEditForm(f => ({ ...f, city: e.target.value }))} /></div>
                  <div><Label>State</Label><Input value={editForm.state} onChange={(e) => setEditForm(f => ({ ...f, state: formatState(e.target.value) }))} maxLength={2} /></div>
                  <div><Label>Zip</Label><Input inputMode="numeric" value={editForm.zip} onChange={(e) => setEditForm(f => ({ ...f, zip: formatZip(e.target.value) }))} maxLength={5} /></div>
                </div>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEdit(false)}>Cancel</Button>
            <Button onClick={saveEdit}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add/Edit Location Dialog */}
      <Dialog open={showLocDialog} onOpenChange={setShowLocDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingLocId ? "Edit Location" : "Add Location"}</DialogTitle>
            <DialogDescription>{editingLocId ? "Update service location details" : "Add a new service location"}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 max-h-[60vh] overflow-y-auto pr-1">
            <div><Label>Location Name</Label><Input value={locForm.name} onChange={(e) => setLocForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Main House" /></div>
            <div><Label>Address</Label><Input value={locForm.address} onChange={(e) => setLocForm(f => ({ ...f, address: e.target.value }))} /></div>
            <div className="grid grid-cols-3 gap-2">
              <div><Label>City</Label><Input value={locForm.city} onChange={(e) => setLocForm(f => ({ ...f, city: e.target.value }))} /></div>
              <div><Label>State</Label><Input value={locForm.state} onChange={(e) => setLocForm(f => ({ ...f, state: formatState(e.target.value) }))} maxLength={2} /></div>
              <div><Label>Zip</Label><Input inputMode="numeric" value={locForm.zip} onChange={(e) => setLocForm(f => ({ ...f, zip: formatZip(e.target.value) }))} maxLength={5} /></div>
            </div>
            <div><Label>Gate Code</Label><Input value={locForm.gate_code} onChange={(e) => setLocForm(f => ({ ...f, gate_code: e.target.value }))} placeholder="e.g. #1234" /></div>
            <div className="grid grid-cols-3 gap-2">
              <div><Label>Pool Size</Label><Input value={locForm.pool_size} onChange={(e) => setLocForm(f => ({ ...f, pool_size: e.target.value }))} placeholder="e.g. 15,000 gal" /></div>
              <div><Label>Pool Type</Label><Input value={locForm.pool_type} onChange={(e) => setLocForm(f => ({ ...f, pool_type: e.target.value }))} placeholder="e.g. Chlorine" /></div>
              <div><Label>Pool Surface</Label><Input value={locForm.pool_surface} onChange={(e) => setLocForm(f => ({ ...f, pool_surface: e.target.value }))} placeholder="e.g. Pebble" /></div>
            </div>
            <div><Label>Service Cost ($/mo)</Label><Input type="number" step="0.01" value={locForm.service_cost} onChange={(e) => setLocForm(f => ({ ...f, service_cost: e.target.value }))} placeholder="0.00" /></div>
            <div><Label>Pet Info</Label><Input value={locForm.pet_info} onChange={(e) => setLocForm(f => ({ ...f, pet_info: e.target.value }))} placeholder="e.g. Dog in backyard" /></div>
            <div><Label>Service Notes</Label><Input value={locForm.service_notes} onChange={(e) => setLocForm(f => ({ ...f, service_notes: e.target.value }))} placeholder="Special service instructions" /></div>
            <div><Label>Notes</Label><Input value={locForm.notes} onChange={(e) => setLocForm(f => ({ ...f, notes: e.target.value }))} placeholder="General notes" /></div>
            <div className="flex items-center gap-2">
              <Switch checked={locForm.monthly_service_client} onCheckedChange={(v) => setLocForm(f => ({ ...f, monthly_service_client: v }))} />
              <Label>Monthly Service Client</Label>
            </div>

            <Separator />
            <p className="text-sm font-semibold text-foreground">Route Assignment</p>
            <div>
              <Label>Technician</Label>
              <Select value={locForm.agent_id} onValueChange={(v) => setLocForm(f => ({ ...f, agent_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Select technician" /></SelectTrigger>
                <SelectContent>{allTechs.map(t => <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Day of Week</Label>
                <Select value={locForm.day_of_week} onValueChange={(v) => setLocForm(f => ({ ...f, day_of_week: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{DAYS.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Frequency</Label>
                <Select value={locForm.visit_frequency} onValueChange={(v) => setLocForm(f => ({ ...f, visit_frequency: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(FREQ_LABELS).map(([val, label]) => <SelectItem key={val} value={val}>{label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowLocDialog(false)}>Cancel</Button>
            <Button onClick={saveLocation}>{editingLocId ? "Save" : "Add"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* FAB Create Menu */}
      {fabOpen && (
        <div className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm" onClick={() => setFabOpen(false)} />
      )}
      <div className="md:hidden fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-50 flex flex-col items-end gap-3">
        {fabOpen && (
          <div className="flex flex-col items-end gap-2.5 animate-in fade-in slide-in-from-bottom-4 duration-200">
            {[
              { label: "Work Order", icon: Inbox, color: "text-[hsl(25,80%,50%)]", path: `/requests/new?customer=${id}` },
              { label: "Task", icon: ClipboardCheck, color: "text-[hsl(210,60%,40%)]", path: `/tasks?customer=${id}` },
              { label: "Expense", icon: Receipt, color: "text-[hsl(25,60%,40%)]", path: `/expenses?customer=${id}` },
              { label: "Invoice", icon: CircleDollarSign, color: "text-[hsl(200,60%,35%)]", path: `/invoices/new?customer=${id}` },
              { label: "Quote", icon: FileText, color: "text-[hsl(345,40%,40%)]", path: `/quotes/new?customer=${id}` },
              { label: "Job", icon: Wrench, color: "text-[hsl(120,50%,35%)]", path: `/jobs/new?customer=${id}` },
            ].map((item) => (
              <button
                key={item.label}
                onClick={() => { setFabOpen(false); navigate(item.path); }}
                className="flex items-center gap-3"
              >
                <span className="text-sm font-semibold text-foreground">{item.label}</span>
                <div className="h-11 w-11 rounded-full flex items-center justify-center shadow-md bg-card border border-border">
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
            fabOpen ? "bg-foreground rotate-45" : "bg-[hsl(43,90%,50%)]"
          )}
        >
          <Plus className="h-7 w-7 text-[hsl(200,40%,15%)]" />
        </button>
      </div>

      <DeleteConfirmDialog
        open={deleteDialog}
        onOpenChange={setDeleteDialog}
        title="Delete Client"
        description="This permanently deletes this client and all of their properties, quotes, invoices and requests."
        onConfirm={deleteCustomer}
      />
    </div>
  );
}
