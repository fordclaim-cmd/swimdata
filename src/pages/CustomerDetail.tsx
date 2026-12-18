import { RecordProvenance } from "@/components/RecordProvenance";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import { formatCents } from "@/lib/money";
import CopyableValue from "@/components/CopyableValue";
import { usePhoneHref, getPhoneHref } from "@/hooks/use-phone-href";
import { useIsMobile } from "@/hooks/use-mobile";
import { isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE, findCustomerByEmail } from "@/lib/duplicate-email";


import { findCustomerByPhone, DUPLICATE_PHONE_MESSAGE } from "@/lib/duplicate-phone";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import ArchiveCustomerDialog from "@/components/ArchiveCustomerDialog";
import { archiveCustomers } from "@/lib/archive-customer";
import { useState, useEffect, useMemo } from "react";
import PhoneInput from "@/components/PhoneInput";
import { formatZip, formatState } from "@/lib/address-utils";
import { logActivity } from "@/lib/activity-log";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import {
  toVisitFrequency,
  updatePrimaryBodyOfWater,
  upsertRouteAssignment,
  upsertServiceAgreement,
} from "@/lib/property-write";
import { useAuth } from "@/hooks/useAuth";
import { tenantPath } from "@/lib/storage-paths";
import { openExternal } from "@/lib/open-external";
import { syncResultToast } from "@/lib/invoice-sync-toast";
import { useToast } from "@/hooks/use-toast";
import { format, formatDistanceToNow } from "date-fns";
import {
  Plus, Pencil, MapPin, Clock, Loader2, Archive, MessageCircle, CheckCircle,
  Phone, FileText, ChevronDown, Trash2, DollarSign, Ban, RefreshCw,
  Mail, User, StickyNote, CalendarDays, Navigation, MoreHorizontal,
  FileQuestion, Wrench, Receipt, Home, CreditCard, Star, Tag,
  Inbox, ClipboardCheck, CircleDollarSign, Users, Zap,
} from "lucide-react";
import { AlertTriangle } from "lucide-react";
import { extractEdgeFunctionError } from "@/lib/edge-errors";
// Which invoices may be voided, shared with the invoice list and manage-invoices (IP-22).
import { officeOffersVoid } from "../../supabase/functions/_shared/invoice-void";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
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
import AutopayLinkDialog from "@/components/AutopayLinkDialog";
import { parseDateOnly, toDateOnlyString } from "@/lib/date-only";
import { finalizeActionLabel, finalizeOutcomeToast } from "@/lib/invoice-finalize-outcome";

interface CustomerData { id: string; name: string; first_name?: string | null; last_name?: string | null; email: string | null; phone: string | null; notes: string | null; created_at: string; status?: string; customer_type?: string; business_name?: string | null; name_source?: string | null; lead_source?: string | null; lead_pipeline_status?: string | null; }
interface ContactData { id: string; customer_id: string; name: string; phone: string | null; email: string | null; role: string | null; sort_order: number; }
interface LocationData { id: string; name: string; address: string; city: string | null; state: string | null; zip: string | null; active: boolean; assigned_agent_id: string | null; day_of_week: number; visit_frequency: string; service_cost: number | null; gate_code?: string | null; pool_type?: string | null; pool_surface?: string | null; pool_size?: string | null; pet_info?: string | null; monthly_service_client: boolean; chemical_preferences?: string | null; service_notes?: string | null; notes?: string | null; }
interface VisitData { id: string; scheduled_date: string; status: string; visit_type: string; property_id: string; agent_id: string; route_assignment_id?: string | null; locations: { name: string; address: string } | null; }


const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FREQ_LABELS: Record<string, string> = { weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly" };
const FREQ_INTERVAL_DAYS: Record<string, number> = { weekly_maintenance: 7, biweekly_maintenance: 14, triweekly_maintenance: 21 };
const REPORT_TYPE_LABELS: Record<string, string> = {
  pool_inspection: "Pool Inspection",
  initial_inspection: "Initial Pool Inspection",
  leak_detection: "Leak Detection",
  equipment_inspection: "Equipment Inspection",
  water_test: "Water Test",
  health_inspection: "Health Inspection",
  survey: "Survey",
  hoa_document: "HOA Document",
  permit: "Permit",
  warranty: "Warranty / Manual",
  other: "Other",
};

/** Every occurrence of `dayOfWeek` from next week out to one year, as YYYY-MM-DD. */
function futureDayOptions(dayOfWeek: number): string[] {
  const out: string[] = [];
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  const shift = ((dayOfWeek - d.getDay()) + 7) % 7 || 7;
  d.setDate(d.getDate() + shift);
  for (let i = 0; i < 52; i++) {
    out.push(toDateOnlyString(d));
    d.setDate(d.getDate() + 7);
  }
  return out;
}

function CustomerBillingTab({ customerId }: { customerId: string }) {
  const { toast } = useToast();
  const { data: invoices = [], isLoading, refetch } = useQuery({
    queryKey: ["customer-invoices", customerId],
    queryFn: async () => {
      const { data, error } = await supabase.from("invoices").select("id, invoice_number, description, status, created_at, amount_due, amount_paid, paid_at, stripe_invoice_id").eq("customer_id", customerId).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!customerId,
    staleTime: 1000 * 60 * 5,
  });

  const handleAction = async (invoiceId: string, action: "finalize" | "sync" | "void", stripeInvoiceId?: string | null) => {
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", { body: { action, invoice_id: invoiceId } });
      // A refused void answers 409 with its reason (IP-22).
      if (error || data?.error) throw new Error(await extractEdgeFunctionError(error, data));
      // finalize contacts nobody unless the draft has a Stripe invoice, which
      // Stripe then emails; the toast says which (IP-24). A sync reports what
      // it did: an invoice with no Stripe link has nothing to sync (IP-39).
      if (action === "finalize") {
        toast(finalizeOutcomeToast(data, stripeInvoiceId));
      } else {
        toast(action === "sync" ? syncResultToast(data) : { title: "Invoice voided" });
      }
      refetch();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const STATUS_COLORS: Record<string, string> = {
    draft: "bg-muted text-muted-foreground", sent: "bg-primary/10 text-primary", open: "bg-primary/10 text-primary", paid: "bg-emerald-500/10 text-success-on-surface", void: "bg-destructive/10 text-destructive",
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
            {inv.amount_paid > 0 && <p className="text-xs text-success-on-surface">Paid: {formatCents(inv.amount_paid)}</p>}
            <div className="flex gap-2 mt-2">
              {inv.status === "draft" && (
                <Button size="sm" variant="outline" onClick={() => handleAction(inv.id, "finalize", inv.stripe_invoice_id)} className="gap-1 text-xs"><CheckCircle className="h-3 w-3" /> {finalizeActionLabel(inv.stripe_invoice_id)}</Button>
              )}
              {inv.status === "sent" && (
                <Button size="sm" variant="outline" onClick={() => handleAction(inv.id, "sync")} className="gap-1 text-xs"><RefreshCw className="h-3 w-3" /> Sync</Button>
              )}
              {officeOffersVoid(inv) && (
                <Button size="sm" variant="outline" onClick={() => handleAction(inv.id, "void")} className="gap-1 text-xs text-destructive"><Ban className="h-3 w-3" /> Void</Button>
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
  const isMobile = useIsMobile();


  const { isAdmin, isManager, user, companyId } = useAuth();
  const queryClient = useQueryClient();
  const canEdit = isAdmin || isManager;
  const { toast } = useToast();
  const [customer, setCustomer] = useState<CustomerData | null>(null);
  const [locations, setLocations] = useState<LocationData[]>([]);
  const [recentVisits, setRecentVisits] = useState<VisitData[]>([]);
  const [techNames, setTechNames] = useState<Record<string, string>>({});
  const [locAssignments, setLocAssignments] = useState<Record<string, { agent_id: string; day_of_week: number }[]>>({});
  const [additionalContacts, setAdditionalContacts] = useState<ContactData[]>([]);
  const [loading, setLoading] = useState(true);
  const [showEdit, setShowEdit] = useState(false);
  const [editForm, setEditForm] = useState({ first_name: "", last_name: "", email: "", phone: "", notes: "", address: "", city: "", state: "", zip: "", customer_type: "residential", business_name: "", name_source: "contact" });
  const [editContacts, setEditContacts] = useState<{ id?: string; name: string; phone: string; email: string; role: string }[]>([]);
  const [showLocDialog, setShowLocDialog] = useState(false);
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [locForm, setLocForm] = useState({ name: "", address: "", city: "", state: "", zip: "", gate_code: "", pool_size: "", pool_type: "", pool_surface: "", pet_info: "", service_cost: "", service_notes: "", notes: "", monthly_service_client: false, agent_id: "", day_of_week: "unassigned", visit_frequency: "weekly_maintenance" });
  const [showRouteDialog, setShowRouteDialog] = useState(false);
  const [routeLocId, setRouteLocId] = useState("");
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [archiveDialog, setArchiveDialog] = useState(false);
  const [routeForm, setRouteForm] = useState({ agent_id: "", day_of_week: "1", visit_frequency: "weekly_maintenance" });
  // Edit / delete for an upcoming scheduled visit (and the route assignment behind it)
  const [visitEdit, setVisitEdit] = useState<{
    visitId: string; assignmentId: string | null; locationId: string;
    agent_id: string; day_of_week: string; visit_frequency: string;
    anchor_date: string | null; end_date: string; scheduled_date: string;
    scope: "single" | "series"; single_date: string;
  } | null>(null);
  const [savingVisit, setSavingVisit] = useState(false);
  const [visitConflict, setVisitConflict] = useState<{
    checking: boolean;
    samePool: boolean;
    stops: { id: string; name: string }[];
  }>({ checking: false, samePool: false, stops: [] });
  const [deleteVisitTarget, setDeleteVisitTarget] = useState<VisitData | null>(null);
  const [allTechs, setAllTechs] = useState<{ user_id: string; full_name: string }[]>([]);
  const [fabOpen, setFabOpen] = useState(false);
  const [autopayOpen, setAutopayOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteBody, setNoteBody] = useState("");
  const [noteLocationId, setNoteLocationId] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingReportId, setEditingReportId] = useState<string | null>(null);
  const [noteSaving, setNoteSaving] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportSaving, setReportSaving] = useState(false);
  const [reportFile, setReportFile] = useState<File | null>(null);
  const [reportForm, setReportForm] = useState({
    title: "",
    report_type: "pool_inspection",
    source: "internal",
    performed_by: "",
    report_date: toDateOnlyString(new Date()),
    location_id: "",
    notes: "",
  });

  const customerPhoneHref = usePhoneHref(customer?.phone);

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
      monthly_service_client: false, agent_id: "", day_of_week: "unassigned", visit_frequency: "weekly_maintenance",
    });
    setShowLocDialog(true);
    searchParams.delete("addPool");
    setSearchParams(searchParams, { replace: true });
  }, [loading, locations.length, searchParams, customer]);
  const { data: profilesData = [] } = useQuery({
    queryKey: ["profiles-basic"],
    queryFn: async () => {
      const { data, error: profilesError } = await supabase.from("profiles").select("user_id, full_name").order("full_name");
      if (profilesError) throw profilesError;
      return data || [];
    },
    staleTime: 1000 * 60 * 5,
  });
  useEffect(() => {
    setAllTechs(profilesData as any);
    const map: Record<string, string> = {};
    ((profilesData as any[]) || []).forEach((p: any) => { if (p?.user_id) map[p.user_id] = p.full_name; });
    if (Object.keys(map).length) setTechNames(prev => ({ ...prev, ...map }));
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
      const todayISO = toDateOnlyString(new Date());
      const cols = "id, scheduled_date, status, visit_type, property_id, agent_id, route_assignment_id, locations(name, address)";
      // Route assignments and past/upcoming visits are independent once we have locIds —
      // run all three in parallel to cut a full round-trip.
      const [raRes, pastRes, futureRes] = await Promise.all([
        supabase
          .from("route_assignments")
          .select("property_id, agent_id, day_of_week")
          .in("property_id", locIds)
          .eq("active", true),
        supabase.from("visits").select(cols).in("property_id", locIds).lt("scheduled_date", todayISO).order("scheduled_date", { ascending: false }).limit(20),
        // Upcoming must come back nearest-first, not farthest-first.
        supabase.from("visits").select(cols).in("property_id", locIds).gte("scheduled_date", todayISO).order("scheduled_date", { ascending: true }).limit(20),
      ]);
      if (raRes.error) console.error("Couldn't read route_assignments", raRes.error);
      if (pastRes.error) console.error("Couldn't read past visits", pastRes.error);
      if (futureRes.error) console.error("Couldn't read upcoming visits", futureRes.error);
      const raMap: Record<string, { agent_id: string; day_of_week: number }[]> = {};
      (raRes.data || []).forEach((r: any) => {
        if (!r.agent_id) return;
        (raMap[r.property_id] ||= []).push({ agent_id: r.agent_id, day_of_week: r.day_of_week });
      });
      setLocAssignments(raMap);
      setRecentVisits([...(futureRes.data || []), ...(pastRes.data || [])] as unknown as VisitData[]);
    }

    // Note: technician names are populated from the cached profiles query effect above.
    // Do NOT overwrite them here — loadData can run before profiles resolve and would
    // wipe the map, making assigned visits show "No technician assigned".
    const map: Record<string, string> = {};
    ((profilesData as any[]) || []).forEach((p: any) => { if (p?.user_id) map[p.user_id] = p.full_name; });
    if (Object.keys(map).length) setTechNames(prev => ({ ...prev, ...map }));
    setLoading(false);
  };

  // Prefer active route assignments; fall back to the legacy column on locations.
  const locTechLabel = (loc: LocationData) => {
    const rows = locAssignments[loc.id] || [];
    const names = Array.from(new Set(rows.map(r => techNames[r.agent_id]).filter(Boolean) as string[]));
    if (names.length) return names.join(", ");
    if (rows.length) return "Assigned";
    if (loc.assigned_agent_id) return techNames[loc.assigned_agent_id] || "Assigned";
    return "Unassigned";
  };
  const locDayLabel = (loc: LocationData) => {
    const rows = locAssignments[loc.id] || [];
    const days = Array.from(new Set(rows.map(r => DAYS[r.day_of_week]).filter(Boolean)));
    if (days.length) return days.join(", ");
    return DAYS[loc.day_of_week] || "Unassigned";
  };
  const visitTechName = (v: VisitData) => {
    if (v.agent_id) return techNames[v.agent_id] || "Assigned";
    const rows = locAssignments[(v as any).property_id] || [];
    const day = v.scheduled_date ? parseDateOnly(v.scheduled_date).getDay() : null;
    const match = day !== null ? rows.find(r => r.day_of_week === day) : undefined;
    const agent = match?.agent_id || (rows.length === 1 ? rows[0].agent_id : undefined);
    return agent ? (techNames[agent] || "Assigned") : undefined;
  };

  const openEdit = () => {
    if (!customer) return;
    // Billing address lives on the customer. Only fall back to the property
    // address when the client has exactly one property (legacy records).
    const loc = locations.length === 1 ? locations[0] : undefined;
    // Fall back to splitting `name` if first/last weren't backfilled yet.
    const parts = (customer.name || "").trim().split(/\s+/);
    const fallbackFirst = parts[0] || "";
    const fallbackLast = parts.length > 1 ? parts[parts.length - 1] : "";
    setEditForm({
      first_name: customer.first_name || fallbackFirst,
      last_name: customer.last_name || fallbackLast,
      email: customer.email || "", phone: customer.phone || "", notes: customer.notes || "",
      address: (customer as any).address || loc?.address || "",
      city: (customer as any).city || loc?.city || "",
      state: (customer as any).state || loc?.state || "",
      zip: (customer as any).zip || loc?.zip || "",
      customer_type: customer.customer_type || "residential",
      business_name: customer.business_name || "",
      name_source: customer.name_source || (customer.customer_type === "commercial" && customer.business_name ? "company" : "contact"),
    });
    setEditContacts(additionalContacts.map(c => ({ id: c.id, name: c.name, phone: c.phone || "", email: c.email || "", role: c.role || "Contact" })));
    setShowEdit(true);
  };

  const saveEdit = async () => {
    if (!customer) return;
    const first = editForm.first_name.trim();
    const last = editForm.last_name.trim();
    const companyName = editForm.business_name.trim();
    const contactName = `${first} ${last}`.replace(/\s+/g, " ").trim();
    const useCompany = editForm.name_source === "company";
    if (useCompany && !companyName) {
      toast({ title: "Company Name is required", description: "It's set as the client name.", variant: "destructive" }); return;
    }
    if (!useCompany && !contactName) {
      toast({ title: "First or Last Name is required", variant: "destructive" }); return;
    }
    if (!editForm.email.trim()) { toast({ title: "Email is required", variant: "destructive" }); return; }
    if (!editForm.phone.trim()) { toast({ title: "Phone is required", variant: "destructive" }); return; }
    const addrError = validateAddressParts({ address: editForm.address, state: editForm.state, zip: editForm.zip });
    if (addrError) { toast({ title: "Check the address", description: addrError, variant: "destructive" }); return; }
    const derivedName = useCompany ? companyName : contactName;
    const dupeEmail = await findCustomerByEmail(editForm.email, customer.id);
    if (dupeEmail) { toast({ title: "Duplicate email", description: `${DUPLICATE_EMAIL_MESSAGE} (${dupeEmail.name})`, variant: "destructive" }); return; }
    const dupePhone = await findCustomerByPhone(editForm.phone, customer.id);
    if (dupePhone) { toast({ title: "Duplicate phone number", description: `${DUPLICATE_PHONE_MESSAGE} (${dupePhone.name})`, variant: "destructive" }); return; }
    const { error } = await supabase.from("customers").update({
      // `name` is auto-synced by the DB trigger, but we send it so older code paths stay consistent.
      name: derivedName,
      first_name: first || null,
      last_name: last || null,
      email: editForm.email || null, phone: editForm.phone || null, notes: editForm.notes || null,
      customer_type: companyName ? "commercial" : "residential",
      business_name: companyName || null,
      name_source: useCompany ? "company" : "contact",
      address: editForm.address || null,
      city: editForm.city || null,
      state: normalizeState(editForm.state) || null,
      zip: editForm.zip || null,
    }).eq("id", customer.id);
    if (error) {
      toast({ title: isDuplicateEmailError(error) ? "Duplicate email" : "Error", description: isDuplicateEmailError(error) ? DUPLICATE_EMAIL_MESSAGE : error.message, variant: "destructive" });
      return;
    }
    // Never blind-write the billing address onto a property: with multiple
    // properties that would overwrite the wrong pool. Only mirror it when the
    // client has exactly one property and that property has no address yet.
    const soleLoc = locations.length === 1 ? locations[0] : undefined;
    if (soleLoc && !soleLoc.address?.trim()) {
      await supabase.from("properties").update({ line1: editForm.address, city: editForm.city || null, state: normalizeState(editForm.state) || null, postal_code: editForm.zip || null }).eq("id", soleLoc.id);
    }
    // Save additional contacts in parallel
    const existingIds = additionalContacts.map(c => c.id);
    const editIds = editContacts.filter(c => c.id).map(c => c.id!);
    const toDelete = existingIds.filter(eid => !editIds.includes(eid));
    const contactWrites = [
      ...(toDelete.length > 0 ? [supabase.from("customer_contacts").delete().in("id", toDelete)] : []),
      ...editContacts.map((c, i) => {
        const payload = { name: c.name, phone: c.phone || null, email: c.email || null, role: c.role || "Contact", sort_order: i };
        return c.id
          ? supabase.from("customer_contacts").update(payload as any).eq("id", c.id)
          : supabase.from("customer_contacts").insert({ customer_id: customer.id, ...payload });
      }),
    ];
    if (contactWrites.length > 0) {
      const contactResults = await Promise.all(contactWrites);
      const failedContact = contactResults.find((r) => r.error);
      if (failedContact?.error) {
        console.error("Error saving additional contacts", failedContact.error);
      }
    }
    toast({ title: "Customer updated" });
    logActivity({ action: "updated", entityType: "customer", entityId: id!, entityLabel: derivedName });
    setShowEdit(false);
    loadData();
  };

  // Service cost is a locked field once a value exists — admin-only to change.
  const serviceCostLocked = !isAdmin && !!editingLocId &&
    Number(locations.find((l) => l.id === editingLocId)?.service_cost || 0) > 0;

  const openAddLocation = () => {
    setEditingLocId(null);
    setLocForm({ name: "", address: "", city: "", state: "", zip: "", gate_code: "", pool_size: "", pool_type: "", pool_surface: "", pet_info: "", service_cost: "", service_notes: "", notes: "", monthly_service_client: false, agent_id: "", day_of_week: "unassigned", visit_frequency: "weekly_maintenance" });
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
      agent_id: loc.assigned_agent_id || "", day_of_week: loc.day_of_week == null ? "unassigned" : String(loc.day_of_week), visit_frequency: loc.visit_frequency || "weekly_maintenance",
    });
    setShowLocDialog(true);
  };

  const saveLocation = async () => {
    if (!locForm.address.trim()) { toast({ title: "Address is required", variant: "destructive" }); return; }
    const locAddrError = validateAddressParts({ address: locForm.address, state: locForm.state, zip: locForm.zip });
    if (locAddrError) { toast({ title: "Check the address", description: locAddrError, variant: "destructive" }); return; }
    // The flat "location" is four records: the property, its primary body of
    // water, its active route assignment and its active service agreement.
    const propertyPayload = {
      nickname: locForm.name.trim() || locForm.address.trim(), line1: locForm.address,
      city: locForm.city || null, state: normalizeState(locForm.state) || null, postal_code: locForm.zip || null,
      gate_code: locForm.gate_code || null, pet_info: locForm.pet_info || null,
      service_notes: locForm.service_notes || null, access_notes: locForm.notes || null,
    };
    const poolPayload = {
      pool_size: locForm.pool_size || null, pool_type: locForm.pool_type || null,
      surface_type: locForm.pool_surface || null,
    };
    const frequency = toVisitFrequency(locForm.visit_frequency);
    const dayOfWeek = locForm.day_of_week === "unassigned" ? null : parseInt(locForm.day_of_week);
    // service_cost is stored in cents — convert dollars → cents on save.
    const serviceCost = locForm.service_cost ? Math.round(parseFloat(locForm.service_cost) * 100) : null;

    let propertyId = editingLocId;
    if (editingLocId) {
      const { error } = await supabase.from("properties").update(propertyPayload).eq("id", editingLocId);
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    } else {
      const { data, error } = await supabase
        .from("properties")
        .insert({ customer_id: id!, ...propertyPayload })
        .select("id")
        .single();
      if (error || !data) { toast({ title: "Error", description: error?.message, variant: "destructive" }); return; }
      propertyId = data.id;
    }

    const { error: waterError } = await updatePrimaryBodyOfWater(propertyId!, poolPayload);
    if (waterError) { toast({ title: "Error", description: waterError.message, variant: "destructive" }); return; }
    const { error: routeError } = await upsertRouteAssignment(propertyId!, {
      agentId: locForm.agent_id || null, dayOfWeek, visitFrequency: frequency,
    });
    if (routeError) { toast({ title: "Error", description: routeError.message, variant: "destructive" }); return; }
    // Service cost is locked once set — only admins may change it.
    if (serviceCost != null && !(editingLocId && serviceCostLocked)) {
      const { error: agreementError } = await upsertServiceAgreement(id!, propertyId!, {
        serviceCost, monthly: locForm.monthly_service_client, visitFrequency: frequency,
      });
      if (agreementError) { toast({ title: "Error", description: agreementError.message, variant: "destructive" }); return; }
    }
    toast({ title: editingLocId ? "Location updated" : "Location added" });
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
    // This read is the only thing standing between the save below and a second
    // identical assignment. Unbound, a failure read as "no duplicate" and the
    // write went through, so the pool got two stops on the same day.
    const { data: existing, error: existingError } = await supabase
      .from("route_assignments")
      .select("id")
      .eq("property_id", routeLocId)
      .eq("day_of_week", dayNum)
      .eq("agent_id", routeForm.agent_id)
      .eq("active", true)
      .maybeSingle();
    if (existingError) { toast({ title: "Couldn't save assignment", description: `Duplicate check failed: ${existingError.message}`, variant: "destructive" }); return; }
    if (existing) { toast({ title: "Duplicate assignment", description: "This location is already assigned to this technician on this day.", variant: "destructive" }); return; }
    const { error } = await upsertRouteAssignment(routeLocId, {
      agentId: routeForm.agent_id, dayOfWeek: dayNum, visitFrequency: toVisitFrequency(routeForm.visit_frequency),
    });
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Route assignment saved" });
    setShowRouteDialog(false);
    loadData();
  };

  const openVisitEdit = async (v: VisitData) => {
    let ra: any = null;
    if (v.route_assignment_id) {
      const { data, error: routeAssignmentsError } = await supabase
        .from("route_assignments")
        .select("id, agent_id, day_of_week, visit_frequency, anchor_date, end_date, route_order, property_id")
        .eq("id", v.route_assignment_id)
        .maybeSingle();
      if (routeAssignmentsError) console.error("Couldn't read route_assignments", routeAssignmentsError);
      ra = data;
    }
    setVisitEdit({
      visitId: v.id,
      assignmentId: ra?.id ?? null,
      locationId: v.property_id,
      agent_id: ra?.agent_id || v.agent_id || "",
      day_of_week: String(ra?.day_of_week ?? parseDateOnly(v.scheduled_date).getDay()),
      visit_frequency: ra?.visit_frequency || v.visit_type || "weekly_maintenance",
      anchor_date: ra?.anchor_date ?? null,
      end_date: ra?.end_date || "none",
      scheduled_date: v.scheduled_date,
      scope: "single",
      single_date: v.scheduled_date,
    });
  };

  // Flag when the chosen tech already has stops on the target day (single-visit moves).
  const conflictAgentId = visitEdit?.scope === "single" ? visitEdit.agent_id : "";
  const conflictDate = visitEdit?.scope === "single" ? (visitEdit.single_date || visitEdit.scheduled_date) : "";
  const conflictVisitId = visitEdit?.visitId ?? "";
  const conflictLocationId = visitEdit?.locationId ?? "";
  useEffect(() => {
    if (!conflictAgentId || !conflictDate) {
      setVisitConflict({ checking: false, samePool: false, stops: [] });
      return;
    }
    let cancelled = false;
    setVisitConflict((s) => ({ ...s, checking: true }));
    (async () => {
      const { data, error } = await supabase
        .from("visits")
        .select("id, property_id, locations(name)")
        .eq("agent_id", conflictAgentId)
        .eq("scheduled_date", conflictDate)
        .neq("status", "cancelled")
        .neq("id", conflictVisitId);
      if (cancelled) return;
      if (error) { setVisitConflict({ checking: false, samePool: false, stops: [] }); return; }
      const stops = (data || []).map((v: any) => ({ id: v.id, name: v.locations?.name || "Unnamed pool" }));
      setVisitConflict({
        checking: false,
        samePool: (data || []).some((v: any) => v.property_id === conflictLocationId),
        stops,
      });
    })();
    return () => { cancelled = true; };
  }, [conflictAgentId, conflictDate, conflictVisitId, conflictLocationId]);

  const saveVisitEdit = async () => {
    if (!visitEdit) return;
    if (!visitEdit.agent_id) { toast({ title: "Select a technician", variant: "destructive" }); return; }
    setSavingVisit(true);
    // Set only on the series path, where the rebuilt visits are upserted and
    // some of them may be absorbed by a booking this rebuild does not own.
    let rebuilt: { written: number; intended: number } | null = null;
    try {
      const dayNum = parseInt(visitEdit.day_of_week);
      const endDate = visitEdit.end_date === "none" ? null : visitEdit.end_date;
      const todayISO = toDateOnlyString(new Date());

      if (visitEdit.scope === "single" || !visitEdit.assignmentId) {
        // Move / reassign THIS visit only — the recurring series is untouched.
        const newDate = visitEdit.single_date || visitEdit.scheduled_date;
        // One-off visit — just move the tech / date.
        const { error } = await supabase.from("visits")
          .update({ agent_id: visitEdit.agent_id, scheduled_date: newDate })
          .eq("id", visitEdit.visitId);
        if (error) {
          if ((error as any).code === "23505") {
            throw new Error("This pool already has a visit scheduled on that date.");
          }
          throw error;
        }
      } else {
        const { error: raErr } = await supabase.from("route_assignments").update({
          agent_id: visitEdit.agent_id,
          day_of_week: dayNum,
          ...(toVisitFrequency(visitEdit.visit_frequency)
            ? { visit_frequency: toVisitFrequency(visitEdit.visit_frequency)! }
            : {}),
          end_date: endDate,
        }).eq("id", visitEdit.assignmentId);
        if (raErr) throw raErr;

        // Rebuild future scheduled visits for this assignment (today forward).
        const { error: delErr } = await supabase.from("visits").delete()
          .eq("route_assignment_id", visitEdit.assignmentId)
          .gte("scheduled_date", todayISO)
          .eq("status", "scheduled");
        if (delErr) throw delErr;

        const interval = FREQ_INTERVAL_DAYS[visitEdit.visit_frequency] || 7;
        const d = new Date();
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() + (((dayNum - d.getDay()) + 7) % 7));
        const rows: any[] = [];
        for (let i = 0; i < 52; i++) {
          const iso = toDateOnlyString(d);
          if (endDate && iso > endDate) break;
          rows.push({
            route_assignment_id: visitEdit.assignmentId,
            property_id: visitEdit.locationId,
            agent_id: visitEdit.agent_id,
            scheduled_date: iso,
            visit_type: "recurring",
            status: "scheduled",
          });
          d.setDate(d.getDate() + interval);
        }
        if (rows.length > 0) {
          // The collision has to be found BEFORE the insert. PostgREST cannot
          // express the ON CONFLICT this needs.
          //
          // The old comment here claimed that dropping the onConflict target
          // makes PostgREST emit an untargeted ON CONFLICT DO NOTHING that
          // absorbs either unique key. MEASURED against this database, through
          // the app's own session, it does not: `Prefer:
          // resolution=ignore-duplicates` with no `on_conflict` parameter
          // targets the PRIMARY KEY alone, and a row hitting either
          // visits_assignment_date_uk or visits_one_live_per_property_date
          // comes back 409 / 23505 with the WHOLE batch unwritten. That threw:
          // this rebuild had already DELETED the assignment's future visits, so
          // one leftover date -- a completed or skipped row, which the delete's
          // status filter spares, or a one-off visit on the same pool -- wiped
          // the series and put nothing back.
          //
          // The delete above cleared this assignment's own scheduled rows, so
          // what can still be in the way is a live visit on the same pool and
          // date, or a non-scheduled row still carrying this assignment. Ask
          // for both, rebuild around them, and report the split.
          const { data: booked, error: bookedErr } = await supabase
            .from("visits")
            .select("scheduled_date, property_id, route_assignment_id, status, job_id")
            .in("scheduled_date", rows.map((r) => r.scheduled_date))
            .or(
              `property_id.eq.${visitEdit.locationId},route_assignment_id.eq.${visitEdit.assignmentId}`,
            );
          if (bookedErr) throw bookedErr;
          // The two indexes are partial on DIFFERENT predicates: the
          // property/date key applies only to (status <> 'cancelled' AND
          // job_id IS NULL), the assignment/date key to every row carrying that
          // assignment, cancelled ones included.
          const taken = new Set(
            (booked || [])
              .filter(
                (r: any) =>
                  r.route_assignment_id === visitEdit.assignmentId ||
                  (r.property_id === visitEdit.locationId &&
                    r.status !== "cancelled" &&
                    r.job_id === null),
              )
              .map((r: any) => r.scheduled_date as string),
          );
          const free = rows.filter((r) => !taken.has(r.scheduled_date));

          let written = 0;
          if (free.length > 0) {
            const { data: landed, error: insErr } = await supabase.from("visits").insert(free).select("id");
            if (insErr) throw insErr;
            written = landed?.length ?? 0;
          }
          rebuilt = { written, intended: rows.length };
        }
        // The route assignment updated above is the source of truth for the
        // technician, day and cadence — there is nothing to mirror back.
      }
      if (rebuilt && rebuilt.written < rebuilt.intended) {
        const alreadyBooked = rebuilt.intended - rebuilt.written;
        toast({
          title: `Rebuilt ${rebuilt.written} of ${rebuilt.intended} visits`,
          description: `${alreadyBooked} date${alreadyBooked === 1 ? "" : "s"} already had a visit on this pool and ${alreadyBooked === 1 ? "was" : "were"} left unchanged.`,
          variant: rebuilt.written === 0 ? "destructive" : undefined,
        });
      } else {
        toast({ title: "Schedule updated" });
      }
      logActivity({
        action: visitEdit.scope === "single" ? "rescheduled visit" : "updated",
        entityType: "visit",
        entityId: visitEdit.visitId,
        entityLabel: "Schedule",
        metadata: {
          scope: visitEdit.scope === "single" ? "this visit only" : "entire series",
          from_date: visitEdit.scheduled_date,
          to_date: visitEdit.scope === "single" ? (visitEdit.single_date || visitEdit.scheduled_date) : undefined,
          tech: allTechs.find((t) => t.user_id === visitEdit.agent_id)?.full_name,
        },
      });
      setVisitEdit(null);
      loadData();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSavingVisit(false);
    }
  };

  const confirmDeleteVisit = async () => {
    if (!deleteVisitTarget) return;
    const { error } = await supabase.from("visits").delete().eq("id", deleteVisitTarget.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Visit deleted" });
    setDeleteVisitTarget(null);
    loadData();
  };

  // Active subscription lookup — drives the "Subscribe" CTA in Billing history.
  const { data: activeSubs = [], refetch: refetchSubs } = useQuery({
    queryKey: ["customer-active-subs", id],
    enabled: !!id && canEdit,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_subscriptions")
        .select("id")
        .eq("customer_id", id!)
        .eq("status", "active");
      if (error) throw error;
      return data ?? [];
    },
  });
  const hasActiveSubscription = activeSubs.length > 0;

  const { data: customFields = [] } = useQuery({
    queryKey: ["custom-field-defs-customer"],
    queryFn: async () => { const { data, error } = await supabase.from("custom_field_definitions").select("id, display_name, field_type").eq("entity_type", "customer").eq("is_active", true).order("sort_order"); if (error) throw error; return data || []; },
    staleTime: 1000 * 60 * 5,
  });

  const { data: customFieldValues = [] } = useQuery({
    queryKey: ["custom-field-values-customer", id],
    queryFn: async () => { if (!id) return []; const { data, error } = await supabase.from("custom_field_values").select("field_id, entity_id, value_text, value_number, value_boolean, value_date, value_datetime, value_json").eq("entity_id", id!); if (error) throw error; return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: locationCustomFields = [] } = useQuery({
    queryKey: ["custom-field-defs-location"],
    queryFn: async () => { const { data, error } = await supabase.from("custom_field_definitions").select("id, display_name, field_type").eq("entity_type", "location").eq("is_active", true).order("sort_order"); if (error) throw error; return data || []; },
    staleTime: 1000 * 60 * 5,
  });

  const locIds = useMemo(() => locations.map(l => l.id), [locations]);
  const { data: locationFieldValues = [] } = useQuery({
    queryKey: ["custom-field-values-locations", locIds],
    queryFn: async () => { if (locIds.length === 0) return []; const { data, error } = await supabase.from("custom_field_values").select("field_id, entity_id, value_text, value_number, value_boolean, value_date, value_datetime, value_json").in("entity_id", locIds); if (error) throw error; return data || []; },
    enabled: locIds.length > 0,
    staleTime: 1000 * 60 * 5,
  });

  const { data: invoices = [] } = useQuery({
    queryKey: ["customer-invoices-sidebar", id],
    queryFn: async () => { const { data, error } = await supabase.from("invoices").select("id, invoice_number, description, status, created_at, amount_due, amount_paid, paid_at").eq("customer_id", id!).order("created_at", { ascending: false }).limit(10); if (error) throw error; return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: quotes = [] } = useQuery({
    queryKey: ["customer-quotes-sidebar", id],
    queryFn: async () => { const { data, error } = await supabase.from("quotes").select("id, subject, status, created_at, amount_total").eq("customer_id", id!).order("created_at", { ascending: false }).limit(10); if (error) throw error; return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: jobs = [] } = useQuery({
    queryKey: ["customer-jobs-sidebar", id],
    queryFn: async () => { const { data, error } = await supabase.from("jobs").select("id, title, status, scheduled_date, created_at, estimated_cost, assigned_agent_id").eq("customer_id", id!).is("deleted_at", null).order("created_at", { ascending: false }).limit(10); if (error) throw error; return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  const { data: requests = [] } = useQuery({
    queryKey: ["customer-requests-sidebar", id],
    queryFn: async () => { const { data, error } = await supabase.from("work_orders").select("id, title, status, requested_date, created_at").eq("customer_id", id!).order("created_at", { ascending: false }).limit(10); if (error) throw error; return data || []; },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });

  // Client notes (shown in the Overview feed)
  const { data: customerNotes = [] } = useQuery({
    queryKey: ["customer-comments", id, "desc"],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_comments")
        .select("id, body, user_id, created_at, property_id")
        .eq("customer_id", id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  // Inspection / external reports (shown in the Overview feed)
  const { data: customerReports = [], refetch: refetchReports } = useQuery({
    queryKey: ["customer-reports", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("customer_reports")
        .select("id, title, report_type, source, performed_by, report_date, notes, property_id, file_path, file_name, created_at, created_by, ai_summary, ai_key_points, ai_status, ai_error")
        .eq("customer_id", id)
        .order("report_date", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  // Everything logged against this client (subscription links sent, sign-ups,
  // status changes, emails, etc.) — shown as timeline events in the Overview.
  const { data: clientActivity = [] } = useQuery({
    queryKey: ["customer-activity-timeline", id],
    enabled: !!id && canEdit,
    staleTime: 1000 * 30,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity_log")
        .select("id, action, entity_type, entity_label, metadata, user_id, created_at")
        .eq("entity_id", id!)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
  });

  // Subscription lifecycle (enrolled / cancelled) as timeline events.
  const { data: subscriptionEvents = [] } = useQuery({
    queryKey: ["customer-subscription-events", id],
    enabled: !!id && canEdit,
    staleTime: 1000 * 60,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_subscriptions")
        .select("id, status, amount, created_at, canceled_at, property_id")
        .eq("customer_id", id!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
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

  const archiveCustomer = async (reason: string, notes: string) => {
    if (!customer) return;
    try {
      await archiveCustomers([customer.id], reason, notes, user?.id);
    } catch (err: any) {
      toast({ title: "Error", description: err?.message, variant: "destructive" });
      return;
    }
    toast({ title: "Client archived" });
    navigate("/customers");
  };

  const activateCustomer = async () => {
    if (!customer) return;
    const { error } = await supabase.from("customers").update({ status: "active" }).eq("id", customer.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Client activated" });
    loadData();
  };

  const deleteCustomer = async () => {
    if (!customer) return;
    const { error } = await supabase.from("customers").delete().eq("id", customer.id);
    if (error) {
      // Invoices / quotes / payment methods / subscriptions now RESTRICT the delete
      // so a cleanup click can never destroy a client's money history.
      const blocked = error.code === "23503" || /foreign key|still referenced/i.test(error.message);
      toast({
        title: blocked ? "Can't delete this client" : "Error",
        description: blocked
          ? "This client still has invoices, quotes, payment methods or subscriptions. Archive the client instead, or remove that billing history first."
          : error.message,
        variant: "destructive",
      });
      return;
    }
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

  const subscriptionTimeline = [
    ...subscriptionEvents.map((s: any) => ({
      kind: "event" as const,
      date: s.created_at,
      item: {
        id: `sub-start-${s.id}`,
        label: "Subscription started",
        detail: `${s.amount ? `$${(Number(s.amount) / 100).toFixed(2)}/month` : "Autopay"}${
          locations.find((l) => l.id === s.property_id)?.name
            ? ` · ${locations.find((l) => l.id === s.property_id)?.name}`
            : ""
        }`,
        user_id: null as string | null,
      },
    })),
    ...subscriptionEvents
      .filter((s: any) => s.canceled_at)
      .map((s: any) => ({
        kind: "event" as const,
        date: s.canceled_at,
        item: { id: `sub-end-${s.id}`, label: "Subscription cancelled", detail: "", user_id: null as string | null },
      })),
  ];

  const activityTimeline = clientActivity.map((a: any) => {
    const meta = (a.metadata || {}) as any;
    let detail = a.entity_label || "";
    if (a.action === "autopay_link_sent") {
      const dests = [meta.sent_to_email, meta.sent_to_phone].filter(Boolean);
      detail = dests.length
        ? `Sent successfully to ${dests.join(" and ")}${meta.amount ? ` — $${Number(meta.amount).toFixed(2)}/mo` : ""}`
        : detail;
    }
    return {
      kind: "event" as const,
      date: a.created_at,
      item: {
        id: `act-${a.id}`,
        label: `${a.action.replace(/_/g, " ")} ${a.entity_type.replace(/_/g, " ")}`.trim(),
        detail,
        user_id: a.user_id as string | null,
      },
    };
  });


  const overviewFeed = [
    ...activeWork.map((w) => ({ kind: "work" as const, date: w.date, item: w })),
    ...subscriptionTimeline,
    ...activityTimeline,
    ...customerNotes.map((n: any) => ({ kind: "note" as const, date: n.created_at, item: n })),
    ...customerReports.map((r: any) => ({ kind: "report" as const, date: r.report_date || r.created_at, item: r })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // Monthly pool fee = sum of all location service costs
  // service_cost is stored in cents — display in dollars.
  const monthlyPoolFee = locations.reduce((sum, loc) => sum + (loc.service_cost ? Number(loc.service_cost) / 100 : 0), 0);

  // Schedule: group visits
  const now = new Date();
  const unscheduledVisits = recentVisits
    .filter(v => v.status === "scheduled" && parseDateOnly(v.scheduled_date) >= now)
    .sort((a, b) => parseDateOnly(a.scheduled_date).getTime() - parseDateOnly(b.scheduled_date).getTime());
  const overdueVisits = recentVisits
    .filter(v => v.status === "scheduled" && parseDateOnly(v.scheduled_date) < now)
    .sort((a, b) => parseDateOnly(b.scheduled_date).getTime() - parseDateOnly(a.scheduled_date).getTime());
  const completedVisits = recentVisits
    .filter(v => v.status === "completed")
    .sort((a, b) => parseDateOnly(b.scheduled_date).getTime() - parseDateOnly(a.scheduled_date).getTime());

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader title={customer.name} subtitle={primaryLoc?.address} showBack />

      <div className="p-4 pb-24 w-full">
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
                    <FileText className="h-4 w-4 mr-2 text-primary" /> Work Order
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
                      <DropdownMenuItem className="text-success-on-surface focus:text-success-on-surface" onClick={activateCustomer}>
                        <Archive className="h-4 w-4 mr-2" /> Activate Client
                      </DropdownMenuItem>
                      {isAdmin && (
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleteDialog(true)}>
                          <Trash2 className="h-4 w-4 mr-2" /> Delete Client
                        </DropdownMenuItem>
                      )}
                    </>
                  ) : (
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setArchiveDialog(true)}>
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
                          <FileText className="h-4 w-4 mr-2 text-primary" /> Work Order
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
                      <DropdownMenuItem className="text-success-on-surface focus:text-success-on-surface" onClick={activateCustomer}>
                        <Archive className="h-4 w-4 mr-2" /> Activate Client
                      </DropdownMenuItem>
                      {isAdmin && (
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleteDialog(true)}>
                          <Trash2 className="h-4 w-4 mr-2" /> Delete Client
                        </DropdownMenuItem>
                      )}
                    </>
                  ) : (
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setArchiveDialog(true)}>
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
                    <CopyableValue
                      value={customer.phone}
                      label="Phone"
                      href={customerPhoneHref}
                      external
                      className="text-xs"
                    >
                      <span className="inline-flex items-center gap-1.5"><Phone className="h-3.5 w-3.5" /> {customer.phone}</span>
                    </CopyableValue>
                  </div>
                )}

                {customer.email && (
                  <CopyableValue value={customer.email} label="Email" href={`mailto:${customer.email}`} className="text-xs mt-1">
                    <span className="inline-flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" /> {customer.email}</span>
                  </CopyableValue>
                )}
                {canEdit && (
                  <>
                    <div className="flex justify-between items-center pt-1.5 mt-1.5 border-t border-border">
                      <span className="text-xs text-muted-foreground">Monthly Pool Fee</span>
                      <span className="text-xs font-medium text-foreground">{monthlyPoolFee > 0 ? `$${monthlyPoolFee.toFixed(2)}` : "$0"}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-xs text-muted-foreground">Autopay</span>
                      <span className="text-xs font-medium text-foreground">{hasActiveSubscription ? "Yes" : "No"}</span>
                    </div>
                  </>
                )}
              </div>
              {/* Mobile additional contacts */}
              {additionalContacts.map((c) => (
                <div key={c.id} className="sm:hidden border-t border-border px-4 py-2 space-y-0.5">
                  <p className="text-sm font-medium text-foreground">{c.name}</p>
                  <Badge variant="secondary" className="text-[10px]">{c.role || "Contact"}</Badge>
                {c.phone && (
                  <div className="flex items-center gap-2 mt-1">
                    <CopyableValue value={c.phone} label="Phone" href={getPhoneHref(c.phone, isMobile)} external className="text-xs">
                      <span className="inline-flex items-center gap-1.5"><Phone className="h-3.5 w-3.5" /> {c.phone}</span>
                    </CopyableValue>
                  </div>
                )}

                  {c.email && (
                    <CopyableValue value={c.email} label="Email" href={`mailto:${c.email}`} className="text-xs mt-1">
                      <span className="inline-flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" /> {c.email}</span>
                    </CopyableValue>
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
                      <td className="px-4 py-3 text-foreground font-medium">
                        <CopyableValue value={customer.name} label="Name" />
                      </td>
                      <td className="px-4 py-3 text-foreground">Primary</td>
                      <td className="px-4 py-3">
                        {customer.phone ? (
                          <CopyableValue value={customer.phone} label="Phone" href={customerPhoneHref} external />
                        ) : "—"}
                      </td>
                      <td className="px-4 py-3">
                        {customer.email ? <CopyableValue value={customer.email} label="Email" href={`mailto:${customer.email}`} /> : "—"}
                      </td>
                    </tr>
                    {additionalContacts.map((c) => (
                      <tr key={c.id} className="border-t border-border">
                        <td className="px-4 py-3 text-foreground font-medium"><CopyableValue value={c.name} label="Name" /></td>
                        <td className="px-4 py-3 text-foreground">{c.role || "Contact"}</td>
                        <td className="px-4 py-3">{c.phone ? <CopyableValue value={c.phone} label="Phone" href={getPhoneHref(c.phone, isMobile)} external /> : "—"}</td>
                        <td className="px-4 py-3">{c.email ? <CopyableValue value={c.email} label="Email" href={`mailto:${c.email}`} /> : "—"}</td>
                      </tr>
                    ))}

                  </tbody>
                </table>
              </div>

              {/* Lead info — origin details carried over from the lead record */}
              {canEdit && (customer.lead_source || customer.notes || customer.created_at) && (
                <div className="border-t border-border p-4 space-y-2">
                  <h3 className="text-sm font-semibold text-foreground">Lead info</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
                    <div>
                      <p className="text-xs text-muted-foreground">Source</p>
                      <p className="text-foreground font-medium">{customer.lead_source || "—"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Created</p>
                      <p className="text-foreground font-medium">{customer.created_at ? format(new Date(customer.created_at), "MMM d, yyyy") : "—"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Pipeline stage</p>
                      <p className="text-foreground font-medium capitalize">{(customer.lead_pipeline_status || "—").replace(/_/g, " ")}</p>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Lead notes</p>
                    {customer.notes ? (
                      <p className="text-sm text-foreground whitespace-pre-wrap">{customer.notes}</p>
                    ) : (
                      <p className="text-sm text-muted-foreground">—</p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Properties — responsive */}
            <div className="rounded-2xl border border-border bg-card">
              <div className="flex items-center justify-between p-4 pb-3">
                <div className="flex items-center gap-3">
                  <h2 className="text-lg font-bold text-foreground">Properties</h2>
                  {canEdit && (
                    <Badge variant="outline" className="font-normal text-muted-foreground">
                      Total Service Costs: <span className="font-semibold text-foreground ml-1">{formatCents(locations.reduce((sum, loc) => sum + (Number(loc.service_cost) || 0), 0))}</span>
                    </Badge>
                  )}
                </div>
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
                        <p className="text-sm font-medium text-foreground">
                          <CopyableValue
                            value={[loc.address, [loc.city, loc.state].filter(Boolean).join(", "), loc.zip].filter(Boolean).join(" ")}
                            label="Address"
                          >
                            {loc.address}
                          </CopyableValue>
                        </p>
                        <p className="text-xs text-muted-foreground select-text">{[loc.city, loc.zip].filter(Boolean).join(", ") || "—"}</p>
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
                      {canEdit && (
                        <span className="font-medium text-foreground">{formatCents(Number(loc.service_cost) || 0)}/mo</span>
                      )}
                      <span className="flex items-center gap-1"><Users className="h-3 w-3" />{locTechLabel(loc)}</span>
                      <span>{locDayLabel(loc)}</span>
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
                       {canEdit && <th className="text-left font-normal text-muted-foreground px-4 py-2">Service Cost</th>}
                       <th className="text-left font-normal text-muted-foreground px-4 py-2">City</th>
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
                         <td className="px-4 py-3 text-foreground">
                           <CopyableValue
                             value={[loc.address, [loc.city, loc.state].filter(Boolean).join(", "), loc.zip].filter(Boolean).join(" ")}
                             label="Address"
                           >
                             {loc.address}
                           </CopyableValue>
                         </td>
                         {canEdit && (
                           <td className="px-4 py-3 text-foreground select-text">{formatCents(Number(loc.service_cost) || 0)}/mo</td>
                         )}
                         <td className="px-4 py-3 text-foreground select-text">{loc.city || "—"}</td>
                         <td className="px-4 py-3 text-foreground select-text">{loc.zip || "—"}</td>
                         <td className="px-4 py-3 text-foreground">{locTechLabel(loc)}</td>
                         <td className="px-4 py-3 text-foreground">{locDayLabel(loc)}</td>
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
                       <td colSpan={canEdit ? 9 : 8} className="px-4 py-6 text-center text-muted-foreground">No properties yet</td>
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
            {canEdit && (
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
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => { setEditingNoteId(null); setNoteBody(""); setNoteLocationId(""); setNoteOpen(true); }}>
                        <FileText className="h-4 w-4 mr-2 text-primary" /> Note
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => { setEditingReportId(null); setReportFile(null); setReportForm({ title: "", report_type: "pool_inspection", source: "internal", performed_by: "", report_date: toDateOnlyString(new Date()), location_id: locations[0]?.id || "", notes: "" }); setReportOpen(true); }}>
                        <ClipboardCheck className="h-4 w-4 mr-2 text-primary" /> Report
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <div className="px-4 pb-4 space-y-1">
                {overviewFeed.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">Nothing here yet</p>
                ) : (
                  overviewFeed.map((entry) => {
                    if (entry.kind === "note") {
                      const n: any = entry.item;
                      return (
                        <div key={`note-${n.id}`} className="flex items-start gap-3 py-2.5 border-b border-border last:border-0">
                          <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                            <FileText className="h-4 w-4 text-primary" strokeWidth={2.5} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <Badge variant="secondary" className="text-[10px] px-1.5 py-0">note</Badge>
                              {(n as any).property_id && (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                                  {locations.find((l) => l.id === (n as any).property_id)?.name || locations.find((l) => l.id === (n as any).property_id)?.address || "Property"}
                                </Badge>
                              )}
                              <span className="text-xs text-muted-foreground">{format(new Date(n.created_at), "MMM d, yyyy")}</span>
                              <span className="text-xs text-muted-foreground">· {techNames[n.user_id] || "Unknown user"}</span>
                            </div>
                            <p className="text-sm text-foreground whitespace-pre-wrap break-words mt-1">{n.body}</p>
                          </div>
                          {(isAdmin || n.user_id === user?.id) && (
                            <div className="flex items-center gap-1 shrink-0">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={() => { setEditingNoteId(n.id); setNoteBody(n.body || ""); setNoteLocationId((n as any).property_id || ""); setNoteOpen(true); }}
                              >
                                <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={async () => {
                                  if (!window.confirm("Delete this note?")) return;
                                  // A delete that RLS refuses matches no rows and returns no error.
                                  const { data, error } = await supabase.from("customer_comments").delete().eq("id", n.id).select("id");
                                  if (error) { toast({ title: "Could not delete note", variant: "destructive" }); return; }
                                  if (!data?.length) {
                                    toast({ title: "Note not deleted", description: "You may not have permission to remove this note.", variant: "destructive" });
                                    queryClient.invalidateQueries({ queryKey: ["customer-comments", id] });
                                    return;
                                  }
                                  queryClient.invalidateQueries({ queryKey: ["customer-comments", id] });
                                  toast({ title: "Note deleted" });
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    }
                    if (entry.kind === "report") {
                      const r: any = entry.item;
                      return (
                        <div key={`report-${r.id}`} className="flex items-start gap-3 py-2.5 border-b border-border last:border-0">
                          <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                            <ClipboardCheck className="h-4 w-4 text-primary" strokeWidth={2.5} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge variant="secondary" className="text-[10px] px-1.5 py-0">report</Badge>
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0">{REPORT_TYPE_LABELS[r.report_type] || r.report_type}</Badge>
                              <span className="text-xs text-muted-foreground">
                                {r.report_date ? format(parseDateOnly(r.report_date), "MMM d, yyyy") : format(new Date(r.created_at), "MMM d, yyyy")}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                · {r.source === "external" ? (r.performed_by ? `External — ${r.performed_by}` : "External") : `By us${r.performed_by ? ` — ${r.performed_by}` : ""}`}
                              </span>
                            </div>
                            <p className="text-sm font-medium mt-1 break-words">{r.title}</p>
                            {r.notes && <p className="text-sm text-muted-foreground whitespace-pre-wrap break-words">{r.notes}</p>}
                            {r.ai_status === "pending" && (
                              <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1.5">
                                <Loader2 className="h-3 w-3 animate-spin" /> Reading the document with AI…
                              </p>
                            )}
                            {r.ai_status === "failed" && (
                              <p className="text-xs text-muted-foreground mt-1">AI summary unavailable{r.ai_error ? ` — ${r.ai_error}` : ""}</p>
                            )}
                            {r.ai_status === "complete" && (r.ai_summary || (r.ai_key_points || []).length > 0) && (
                              <div className="mt-2 rounded-lg border border-border bg-muted/40 p-2.5">
                                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">AI summary</p>
                                {r.ai_summary && <p className="text-sm text-foreground mt-1 whitespace-pre-wrap break-words">{r.ai_summary}</p>}
                                {(r.ai_key_points || []).length > 0 && (
                                  <ul className="mt-1.5 list-disc pl-4 space-y-0.5">
                                    {(r.ai_key_points as string[]).map((kp, i) => (
                                      <li key={i} className="text-sm text-muted-foreground break-words">{kp}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )}
                            <div className="flex items-center gap-3 mt-1">
                              {r.file_path && (
                                <button
                                  className="text-xs text-primary underline"
                                  onClick={async () => {
                                    const { data, error } = await supabase.storage.from("customer-reports").createSignedUrl(r.file_path, 3600);
                                    if (error || !data?.signedUrl) { toast({ title: "Could not open file", variant: "destructive" }); return; }
                                    openExternal(data.signedUrl);
                                  }}
                                >
                                  {r.file_name || "Open attachment"}
                                </button>
                              )}
                              <span className="text-[11px] text-muted-foreground">Added by {techNames[r.created_by] || "Unknown user"}</span>
                            </div>
                          </div>
                          {(isAdmin || r.created_by === user?.id) && (
                            <div className="flex items-center gap-1 shrink-0">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={() => {
                                  setEditingReportId(r.id);
                                  setReportFile(null);
                                  setReportForm({
                                    title: r.title || "",
                                    report_type: r.report_type || "pool_inspection",
                                    source: r.source || "internal",
                                    performed_by: r.performed_by || "",
                                    report_date: r.report_date || toDateOnlyString(new Date()),
                                    location_id: r.property_id || "",
                                    notes: r.notes || "",
                                  });
                                  setReportOpen(true);
                                }}
                              >
                                <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={async () => {
                                  if (!window.confirm("Delete this report?")) return;
                                  const { error } = await (supabase as any).from("customer_reports").delete().eq("id", r.id);
                                  if (error) { toast({ title: "Could not delete report", variant: "destructive" }); return; }
                                  if (r.file_path) { try { await supabase.storage.from("customer-reports").remove([r.file_path]); } catch { /* best effort */ } }
                                  refetchReports();
                                  toast({ title: "Report deleted" });
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    }
                    if (entry.kind === "event") {
                      const e: any = entry.item;
                      return (
                        <div key={e.id} className="flex items-start gap-3 py-2.5 border-b border-border last:border-0">
                          <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center shrink-0">
                            <Clock className="h-4 w-4 text-muted-foreground" strokeWidth={2.5} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-foreground capitalize break-words">{e.label}</p>
                            <div className="flex items-center gap-2 flex-wrap mt-0.5">
                              <span className="text-xs text-muted-foreground">{format(new Date(entry.date), "MMM d, yyyy h:mm a")}</span>
                              {e.user_id && (
                                <span className="text-xs text-muted-foreground">· {techNames[e.user_id] || "Unknown user"}</span>
                              )}
                              {e.detail && <span className="text-xs text-muted-foreground">· {e.detail}</span>}
                            </div>
                          </div>
                        </div>
                      );
                    }
                    const item: any = entry.item;
                    return (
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
                    );
                  })
                )}
              </div>
            </div>
            )}

          </div>

          {/* RIGHT COLUMN — Contact info, Tags, Comms, Billing, Payment Methods, Notes */}
          <div className="space-y-2 sm:space-y-6">

            {/* Tags — desktop only */}
            <div className="hidden sm:block rounded-xl border border-border bg-card p-4">
              <h2 className="text-lg font-bold text-foreground mb-3">Tags</h2>
              <p className="text-sm text-muted-foreground">This client has no tags</p>
            </div>

            {/* Last Communication */}
            {canEdit && customer.phone && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h2 className="text-lg font-bold text-foreground mb-3">Last client communication</h2>
                <CommsTab phone={customer.phone} extraPhones={additionalContacts.map((c) => c.phone)} />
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

                {!hasActiveSubscription && (
                  <Button
                    size="sm"
                    onClick={() => setAutopayOpen(true)}
                    className="w-full mb-3 h-9 gap-1.5"
                  >
                    <Zap className="h-4 w-4" /> Subscribe
                  </Button>
                )}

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
                              {entry.status === "sent" && entry.type === "invoice" &&<span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200">sent</span>}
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
            {canEdit && (
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-bold text-foreground">Payment Methods</h2>
              </div>
              <p className="text-sm text-muted-foreground">No payment method saved on file for this client.</p>
            </div>
            )}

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

            <RecordProvenance record={customer as any} className="px-1" createdLabel="Created" />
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
          {locations.filter(l => (locAssignments[l.id] || []).length > 0 || l.assigned_agent_id).length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">No route assignments yet</p>
          ) : (
            <div className="space-y-0">
              {locations.filter(l => (locAssignments[l.id] || []).length > 0 || l.assigned_agent_id).map((loc) => (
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
                    <p className="text-sm font-medium text-foreground">{locTechLabel(loc)}</p>
                    <p className="text-xs text-muted-foreground">{locDayLabel(loc)} · {FREQ_LABELS[loc.visit_frequency] || loc.visit_frequency}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        {/* Schedule Section — full-width, bottom */}
        <div className="hidden sm:block mt-6 rounded-xl border border-border bg-card">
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
          <Tabs defaultValue="upcoming" className="px-4 pb-4">
            <TabsList className="w-full grid grid-cols-2 h-auto p-0 bg-transparent gap-0 mb-3">
              <TabsTrigger value="upcoming" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent text-sm py-2">Upcoming</TabsTrigger>
              <TabsTrigger value="history" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent text-sm py-2">History</TabsTrigger>
            </TabsList>

            <TabsContent value="upcoming" className="mt-0 space-y-4">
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

              {/* Upcoming visits */}
              {unscheduledVisits.length > 0 && (
                <div>
                  <p className="text-sm font-semibold text-foreground mb-2">Upcoming</p>
                  {unscheduledVisits.slice(0, 5).map((v) => (
                    <div key={v.id} className="group flex items-center justify-between py-2 border-b border-border last:border-0 hover:bg-muted/50 -mx-1 px-1 rounded">
                      <div onClick={() => navigate(`/visit/${v.id}`)} className="flex-1 min-w-0 cursor-pointer">
                        <p className="text-sm font-medium text-foreground">{v.locations?.name || "Pool Service"}</p>
                        <p className="text-xs text-muted-foreground">re: {customer.name}</p>
                        <p className="text-xs text-primary/80 mt-0.5">
                          {visitTechName(v) ? `Tech: ${visitTechName(v)}` : "No technician assigned"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <div onClick={() => navigate(`/visit/${v.id}`)} className="text-right cursor-pointer">
                          <p className="text-xs text-foreground">{format(parseDateOnly(v.scheduled_date), "MMM d, yyyy")}</p>
                          <p className="text-xs text-muted-foreground">{visitTechName(v) ? "Assigned" : "Unassigned"}</p>
                        </div>
                        {canEdit && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={(e) => { e.stopPropagation(); openVisitEdit(v); }} aria-label="Edit schedule">
                              <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={(e) => { e.stopPropagation(); setDeleteVisitTarget(v); }} aria-label="Delete visit">
                              <Trash2 className="h-3.5 w-3.5 text-destructive" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {unscheduledVisits.length === 0 && jobs.filter((j: any) => !j.scheduled_date && j.status !== "completed" && j.status !== "cancelled").length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-4">No upcoming schedule items</p>
              )}
            </TabsContent>

            <TabsContent value="history" className="mt-0 space-y-4">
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
                        <p className="text-xs text-destructive font-medium">{format(parseDateOnly(v.scheduled_date), "MMM d, yyyy")}</p>
                        <p className="text-xs text-muted-foreground">{visitTechName(v) ? `Assigned to ${visitTechName(v)}` : "Assigned"}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Completed / skipped / cancelled visits */}
              {completedVisits.length > 0 && (
                <div>
                  <p className="text-sm font-semibold text-muted-foreground mb-2">Completed</p>
                  {completedVisits.map((v) => (
                    <div key={v.id} onClick={() => navigate(`/visit/${v.id}`)} className="flex items-center justify-between py-2 border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 -mx-1 px-1 rounded">
                      <div>
                        <p className="text-sm font-medium text-foreground">{v.locations?.name || "Pool Service"}</p>
                        <p className="text-xs text-muted-foreground">re: {customer.name}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-muted-foreground">{format(parseDateOnly(v.scheduled_date), "MMM d, yyyy")}</p>
                        <p className="text-xs text-muted-foreground">{techNames[v.agent_id] ? `${v.status === "completed" ? "Completed" : v.status === "skipped" ? "Skipped" : "Cancelled"} by ${techNames[v.agent_id]}` : (v.status === "completed" ? "Completed" : v.status === "skipped" ? "Skipped" : "Cancelled")}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {overdueVisits.length === 0 && completedVisits.length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-4">No history</p>
              )}
            </TabsContent>

          </Tabs>
        </div>

      </div>

      {/* New Note Dialog */}
      <Dialog open={noteOpen} onOpenChange={(o) => { setNoteOpen(o); if (!o) { setEditingNoteId(null); setNoteBody(""); setNoteLocationId(""); } }}>

        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingNoteId ? "Edit Note" : "New Note"}</DialogTitle>
            <DialogDescription>Notes are internal and appear in the client overview.</DialogDescription>
          </DialogHeader>
          <Textarea value={noteBody} onChange={(e) => setNoteBody(e.target.value)} rows={5} placeholder="Write a note..." />
          {locations.length > 0 && (
            <div>
              <Label>Property</Label>
              <Select value={noteLocationId || "none"} onValueChange={(v) => setNoteLocationId(v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Select property" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No specific property</SelectItem>
                  {locations.map((l) => (<SelectItem key={l.id} value={l.id}>{l.name || l.address}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteOpen(false)} disabled={noteSaving}>Cancel</Button>
            <Button
              disabled={!noteBody.trim() || noteSaving}
              onClick={async () => {
                if (!id || !user) return;
                setNoteSaving(true);
                // An edit that RLS refuses matches no rows and returns no error, so
                // both writes return the row and an empty result is a refusal.
                const { data, error } = editingNoteId
                  ? await supabase.from("customer_comments").update({ body: noteBody.trim(), property_id: noteLocationId || null }).eq("id", editingNoteId).select("id")
                  : await supabase.from("customer_comments").insert({ customer_id: id!, user_id: user.id, body: noteBody.trim(), property_id: noteLocationId || null }).select("id");
                setNoteSaving(false);
                if (error) { toast({ title: "Could not save note", variant: "destructive" }); return; }
                if (!data?.length) {
                  toast({ title: "Note not saved", description: "You can only edit your own notes.", variant: "destructive" });
                  return;
                }
                setNoteOpen(false);
                setNoteBody("");
                setNoteLocationId("");
                setEditingNoteId(null);
                queryClient.invalidateQueries({ queryKey: ["customer-comments", id] });
              }}
            >
              {noteSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null} {editingNoteId ? "Save Changes" : "Save Note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New Report Dialog */}
      <Dialog open={reportOpen} onOpenChange={(o) => { setReportOpen(o); if (!o) { setEditingReportId(null); setReportFile(null); } }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingReportId ? "Edit Report" : "New Report"}</DialogTitle>
            <DialogDescription>
              Upload any report or document for this client — pool inspections (leak detection, initial inspection),
              health inspection reports, property surveys, HOA documents, permits, warranties and more. Performed by us
              or by an outside company.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Title <span className="text-destructive">*</span></Label>
              <Input value={reportForm.title} onChange={(e) => setReportForm({ ...reportForm, title: e.target.value })} placeholder="e.g. Leak Detection Report — main pool" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Report type</Label>
                <Select value={reportForm.report_type} onValueChange={(v) => setReportForm({ ...reportForm, report_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(REPORT_TYPE_LABELS).map(([v, l]) => (
                      <SelectItem key={v} value={v}>{l}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Performed by</Label>
                <Select value={reportForm.source} onValueChange={(v) => setReportForm({ ...reportForm, source: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="internal">Us (in-house)</SelectItem>
                    <SelectItem value="external">External company</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{reportForm.source === "external" ? "Company / inspector" : "Technician / inspector"}</Label>
                <Input value={reportForm.performed_by} onChange={(e) => setReportForm({ ...reportForm, performed_by: e.target.value })} placeholder={reportForm.source === "external" ? "e.g. ABC Leak Detection" : "e.g. AJ Sherman"} />
              </div>
              <div>
                <Label>Report date</Label>
                <Input type="date" value={reportForm.report_date} onChange={(e) => setReportForm({ ...reportForm, report_date: e.target.value })} />
              </div>
            </div>
            {locations.length > 0 && (
              <div>
                <Label>Property</Label>
                <Select value={reportForm.location_id || "none"} onValueChange={(v) => setReportForm({ ...reportForm, location_id: v === "none" ? "" : v })}>
                  <SelectTrigger><SelectValue placeholder="Select property" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No specific property</SelectItem>
                    {locations.map((l) => (<SelectItem key={l.id} value={l.id}>{l.name || l.address}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <Label>{editingReportId ? "Replace attachment (optional)" : "Attachment (PDF or image)"}</Label>
              <Input type="file" accept="application/pdf,image/*" onChange={(e) => setReportFile(e.target.files?.[0] || null)} />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea rows={3} value={reportForm.notes} onChange={(e) => setReportForm({ ...reportForm, notes: e.target.value })} placeholder="Findings, recommendations..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReportOpen(false)} disabled={reportSaving}>Cancel</Button>
            <Button
              disabled={!reportForm.title.trim() || reportSaving}
              onClick={async () => {
                if (!id) return;
                setReportSaving(true);
                let filePath: string | null = null;
                if (reportFile) {
                  // Storage is tenant-fenced: every object path must start with the company id.
                  if (!companyId) { setReportSaving(false); toast({ title: "Could not upload the file", variant: "destructive" }); return; }
                  const ext = reportFile.name.split(".").pop() || "dat";
                  const path = tenantPath(companyId, "customer-reports", id, `${crypto.randomUUID()}.${ext}`);
                  const { error: upErr } = await supabase.storage.from("customer-reports")
                    .upload(path, reportFile, { contentType: reportFile.type || undefined, upsert: false });
                  if (upErr) { setReportSaving(false); toast({ title: "Could not upload the file", variant: "destructive" }); return; }
                  filePath = path;
                }
                const baseFields = {
                  property_id: reportForm.location_id || null,
                  title: reportForm.title.trim(),
                  report_type: reportForm.report_type,
                  source: reportForm.source,
                  performed_by: reportForm.performed_by.trim() || null,
                  report_date: reportForm.report_date,
                  notes: reportForm.notes.trim() || null,
                };
                const { data: inserted, error } = editingReportId
                  ? await (supabase as any)
                      .from("customer_reports")
                      .update({
                        ...baseFields,
                        ...(filePath
                          ? {
                              file_path: filePath,
                              file_name: reportFile?.name || null,
                              mime_type: reportFile?.type || null,
                              ai_status: "pending",
                              ai_summary: null,
                              ai_key_points: [],
                              ai_error: null,
                            }
                          : {}),
                      })
                      .eq("id", editingReportId)
                      .select("id")
                      .single()
                  : await (supabase as any).from("customer_reports").insert({
                      customer_id: id,
                      ...baseFields,
                      file_path: filePath,
                      file_name: reportFile?.name || null,
                      mime_type: reportFile?.type || null,
                      ai_status: filePath ? "pending" : null,
                    }).select("id").single();
                setReportSaving(false);
                if (error) {
                  if (filePath) { try { await supabase.storage.from("customer-reports").remove([filePath]); } catch { /* best effort */ } }
                  toast({ title: "Could not save report", variant: "destructive" });
                  return;
                }
                const newFile = reportFile;
                const wasEditing = !!editingReportId;
                setReportOpen(false);
                setReportFile(null);
                setEditingReportId(null);
                refetchReports();
                toast({ title: wasEditing ? "Report updated" : "Report added" });
                if (filePath && inserted?.id) {
                  toast({ title: "Reading the document with AI…" });
                  supabase.functions
                    .invoke("summarize-customer-report", { body: { report_id: inserted.id } })
                    .then(({ error: fnErr }) => {
                      refetchReports();
                      if (fnErr) toast({ title: "AI summary failed", description: newFile?.name || undefined, variant: "destructive" });
                      else toast({ title: "AI summary ready" });
                    });
                }
              }}
            >
              {reportSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null} Save Report
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={showEdit} onOpenChange={setShowEdit}>
        <DialogContent className="max-h-[85vh] flex flex-col" onPointerDownOutside={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>Edit Customer</DialogTitle><DialogDescription>Update customer info</DialogDescription></DialogHeader>
          <div className="space-y-3 py-2 overflow-y-auto flex-1 -mx-6 px-6" onTouchMove={(e) => e.stopPropagation()}>
            {/* Company Name — always available */}
            <div><Label>Company Name</Label><Input value={editForm.business_name} onChange={(e) => setEditForm(f => ({ ...f, business_name: e.target.value }))} placeholder="e.g. O Reilly Apartments" /></div>
            {/* Which name is used as the client name */}
            <div className="rounded-lg border border-border p-3 space-y-2">
              <Label className="text-sm font-medium">Use as client name</Label>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant={editForm.name_source !== "company" ? "default" : "outline"} onClick={() => setEditForm(f => ({ ...f, name_source: "contact" }))}>Contact name</Button>
                <Button type="button" size="sm" variant={editForm.name_source === "company" ? "default" : "outline"} onClick={() => setEditForm(f => ({ ...f, name_source: "company" }))}>Company name</Button>
              </div>
              <p className="text-xs text-muted-foreground truncate">
                Shows as: {(editForm.name_source === "company" ? editForm.business_name.trim() : `${editForm.first_name} ${editForm.last_name}`.trim()) || "—"}
              </p>
            </div>
            <Separator />
            <p className="text-xs font-medium text-muted-foreground">Primary Contact</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>First Name {editForm.name_source !== "company" && <span className="text-destructive">*</span>}</Label>
                <Input value={editForm.first_name} onChange={(e) => setEditForm(f => ({ ...f, first_name: e.target.value }))} placeholder="John" />
              </div>
              <div>
                <Label>Last Name {editForm.name_source !== "company" && <span className="text-destructive">*</span>}</Label>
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

            {canEdit && (
              <div className="pt-2 border-t border-border">
                <p className="text-xs font-medium text-muted-foreground mb-2">Other Data</p>
                <div className="space-y-2">
                  <div>
                    <Label>Total Service Costs</Label>
                    <Input value={`$${monthlyPoolFee.toFixed(2)}`} readOnly disabled className="bg-muted" />
                    <p className="text-xs text-muted-foreground mt-1">
                      Sum of the monthly service cost of all {locations.length} attached {locations.length === 1 ? "property" : "properties"}. Edit each property to change it.
                    </p>
                  </div>
                  {locations.length > 0 && (
                    <div className="rounded-lg border border-border divide-y divide-border">
                      {locations.map((loc) => (
                        <div key={loc.id} className="flex items-center justify-between px-3 py-1.5 gap-3">
                          <span className="text-xs text-muted-foreground truncate">{loc.name || loc.address}</span>
                          <span className="text-xs font-medium text-foreground whitespace-nowrap">
                            ${((Number(loc.service_cost) || 0) / 100).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-border">
              <p className="text-xs font-medium text-muted-foreground mb-2">Billing Address</p>
              {locations.length > 1 && (
                <p className="text-xs text-muted-foreground mb-2">
                  This client has {locations.length} properties — edit each property's service address from the Properties list.
                </p>
              )}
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
            <div><Label>Location Name</Label><Input value={locForm.name} onChange={(e) => setLocForm(f => ({ ...f, name: e.target.value }))} placeholder="Optional — defaults to street address" /></div>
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
            {canEdit && (
              <div>
                <Label>Service Cost ($/mo)</Label>
                <Input type="number" step="0.01" value={locForm.service_cost} disabled={serviceCostLocked} onChange={(e) => setLocForm(f => ({ ...f, service_cost: e.target.value }))} placeholder="0.00" />
                {serviceCostLocked && <p className="text-[11px] text-muted-foreground mt-1">Locked — only an admin can change the service cost once it is set.</p>}
              </div>
            )}
            <div><Label>Pet Info</Label><Input value={locForm.pet_info} onChange={(e) => setLocForm(f => ({ ...f, pet_info: e.target.value }))} placeholder="e.g. Dog in backyard" /></div>
            <div><Label>Service Notes</Label><Input value={locForm.service_notes} onChange={(e) => setLocForm(f => ({ ...f, service_notes: e.target.value }))} placeholder="Special service instructions" /></div>
            <div><Label>Notes</Label><Input value={locForm.notes} onChange={(e) => setLocForm(f => ({ ...f, notes: e.target.value }))} placeholder="General notes" /></div>
            {canEdit && (
              <div className="flex items-center gap-2">
                <Switch checked={!!locForm.agent_id} disabled />
                <Label className="text-muted-foreground">
                  Monthly Service Client — set automatically when a pool tech is assigned
                </Label>
              </div>
            )}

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
                  <SelectTrigger><SelectValue placeholder="Unassigned" /></SelectTrigger>
                  <SelectContent><SelectItem value="unassigned">Unassigned</SelectItem>{DAYS.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}</SelectContent>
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
              { label: "Expense", icon: Receipt, color: "text-[hsl(25,60%,40%)]", path: `/expenses?new=1&customer=${id}` },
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
      <ArchiveCustomerDialog
        open={archiveDialog}
        onOpenChange={setArchiveDialog}
        onConfirm={archiveCustomer}
      />

      {/* Edit Route Assignment / upcoming visit */}
      <Dialog open={!!visitEdit} onOpenChange={(o) => { if (!o) setVisitEdit(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Schedule</DialogTitle>
            <DialogDescription>Move just this one visit, or change the whole recurring series.</DialogDescription>
          </DialogHeader>
          {visitEdit && (
            <div className="space-y-3 py-1">
              {visitEdit.assignmentId && (
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={visitEdit.scope === "single" ? "default" : "outline"}
                    onClick={() => setVisitEdit(s => s && ({ ...s, scope: "single" }))}
                    className="h-auto py-2 flex-col items-start text-left"
                  >
                    <span className="text-sm font-semibold">This visit only</span>
                    <span className="text-[11px] font-normal opacity-80">Sick day / one-time move</span>
                  </Button>
                  <Button
                    type="button"
                    variant={visitEdit.scope === "series" ? "default" : "outline"}
                    onClick={() => setVisitEdit(s => s && ({ ...s, scope: "series" }))}
                    className="h-auto py-2 flex-col items-start text-left"
                  >
                    <span className="text-sm font-semibold">All future visits</span>
                    <span className="text-[11px] font-normal opacity-80">Change the recurring route</span>
                  </Button>
                </div>
              )}

              {visitEdit.scope === "single" && (
                <div>
                  <Label>Visit Date <span className="text-destructive">*</span></Label>
                  <Input
                    type="date"
                    value={visitEdit.single_date}
                    onChange={(e) => setVisitEdit(s => s && ({ ...s, single_date: e.target.value }))}
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Only the {format(parseDateOnly(visitEdit.scheduled_date), "MMM d, yyyy")} stop moves. Every other visit stays as-is.
                  </p>
                </div>
              )}

              <div>
                <Label>Tech <span className="text-destructive">*</span></Label>
                <Select value={visitEdit.agent_id} onValueChange={(v) => setVisitEdit(s => s && ({ ...s, agent_id: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select technician" /></SelectTrigger>
                  <SelectContent>{allTechs.map(t => <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>

              {visitEdit.scope === "single" && !visitConflict.checking && visitConflict.stops.length > 0 && (
                <Alert variant={visitConflict.samePool ? "destructive" : "default"} className={visitConflict.samePool ? "" : "border-gold/60 bg-gold/10"}>
                  <AlertTriangle className="h-4 w-4" strokeWidth={2.5} />
                  <AlertTitle className="text-sm">
                    {visitConflict.samePool ? "Duplicate stop conflict" : "Schedule conflict"}
                  </AlertTitle>
                  <AlertDescription className="text-xs">
                    {visitConflict.samePool ? (
                      <>This pool already has a visit on{" "}
                      {format(parseDateOnly(visitEdit.single_date || visitEdit.scheduled_date), "EEE, MMM d")}. Saving will fail — pick another date.</>
                    ) : (
                      <>
                        {allTechs.find((t) => t.user_id === visitEdit.agent_id)?.full_name || "This tech"} already has{" "}
                        {visitConflict.stops.length} stop{visitConflict.stops.length === 1 ? "" : "s"} on{" "}
                        {format(parseDateOnly(visitEdit.single_date || visitEdit.scheduled_date), "EEE, MMM d")}:{" "}
                        {visitConflict.stops.slice(0, 3).map((s) => s.name).join(", ")}
                        {visitConflict.stops.length > 3 ? `, +${visitConflict.stops.length - 3} more` : ""}. You can still save.
                      </>
                    )}
                  </AlertDescription>
                </Alert>
              )}
              <div>
                <Label>Day of Week <span className="text-destructive">*</span></Label>
                <Select
                  value={visitEdit.day_of_week}
                  onValueChange={(v) => setVisitEdit(s => s && ({ ...s, day_of_week: v, end_date: "none" }))}
                  disabled={!visitEdit.assignmentId || visitEdit.scope === "single"}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{DAYS.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}</SelectContent>
                </Select>
                {visitEdit.assignmentId && visitEdit.scope === "series" && (
                  <p className="text-xs text-primary mt-1">Changing the Day of Week will reset the dates below.</p>
                )}
              </div>
              <div>
                <Label>Frequency <span className="text-destructive">*</span></Label>
                <Select
                  value={visitEdit.visit_frequency}
                  onValueChange={(v) => setVisitEdit(s => s && ({ ...s, visit_frequency: v }))}
                  disabled={!visitEdit.assignmentId || visitEdit.scope === "single"}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(FREQ_LABELS).map(([val, label]) => <SelectItem key={val} value={val}>{label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Started On</Label>
                <p className="text-sm text-muted-foreground">
                  {format(parseDateOnly(visitEdit.anchor_date || visitEdit.scheduled_date), "EEE, MMMM d, yyyy")}
                </p>
              </div>
              <div>
                <Label>Stop After <span className="text-destructive">*</span></Label>
                <Select
                  value={visitEdit.end_date}
                  onValueChange={(v) => setVisitEdit(s => s && ({ ...s, end_date: v }))}
                  disabled={!visitEdit.assignmentId || visitEdit.scope === "single"}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent className="max-h-64">
                    <SelectItem value="none">No end</SelectItem>
                    {futureDayOptions(parseInt(visitEdit.day_of_week)).map((iso) => (
                      <SelectItem key={iso} value={iso}>{format(parseDateOnly(iso), "EEE, MMM d, yyyy")}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">Visits stop after this date. Default is no end.</p>
              </div>
              {!visitEdit.assignmentId && (
                <p className="text-xs text-muted-foreground">This is a one-off visit, so only the technician can be changed.</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setVisitEdit(null)}>Cancel</Button>
            <Button onClick={saveVisitEdit} disabled={savingVisit}>
              {savingVisit ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete a single upcoming visit */}
      <Dialog open={!!deleteVisitTarget} onOpenChange={(o) => { if (!o) setDeleteVisitTarget(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete visit</DialogTitle>
            <DialogDescription>
              {deleteVisitTarget
                ? `Remove the ${format(parseDateOnly(deleteVisitTarget.scheduled_date), "MMM d, yyyy")} stop at ${deleteVisitTarget.locations?.name || "this pool"}? Other visits on this route stay scheduled.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteVisitTarget(null)}>Cancel</Button>
            <Button variant="destructive" onClick={confirmDeleteVisit}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {canEdit && customer && (
        <AutopayLinkDialog
          open={autopayOpen}
          onOpenChange={(o) => { setAutopayOpen(o); if (!o) refetchSubs(); }}
          leadId={customer.id}
          leadName={customer.name}
          leadEmail={customer.email}
          leadPhone={customer.phone}
        />
      )}
    </div>
  );
}
