import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  User, MapPin, Calendar, Clock, Phone, Mail, Copy, Edit2, Loader2,
  MoreHorizontal, FileText, Briefcase, Archive, Trash2, Printer, Check, X, UserCheck, CalendarIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import AddressAutocomplete from "@/components/AddressAutocomplete";
import { formatState, formatZip } from "@/lib/address-utils";
import { useAuth } from "@/hooks/useAuth";
import { fetchRouteTechs } from "@/lib/route-techs";
import { invalidateWorkOrderRelated, workOrderKeys } from "@/lib/query-keys";
import { RequestPhotos } from "@/components/RequestPhotos";
import WorkOrderNotes from "@/components/WorkOrderNotes";
import WorkOrderCustomFields from "@/components/WorkOrderCustomFields";
import { fetchWorkOrderConversions } from "@/lib/work-order-convertible";
import {
  SERVICE_TIME_WINDOW,
  SERVICE_TIME_WINDOW_MESSAGE,
  WORK_ORDER_DELETE_ROLES,
  canDeleteWorkOrder,
  canOpenQuotes,
  isWorkOrderConverted,
  serviceTimeInWindow,
  workOrderConvertPath,
} from "@/lib/work-order-rules";

// A write the database refuses (RLS, or a row deleted since the page loaded)
// is a zero-row SUCCESS in Postgres: no error, no rows. Every update here reads
// its rows back and reports this instead of a success that never happened.
const NOTHING_CHANGED =
  "Nothing changed. You may not have permission to change this work order, or it was deleted.";

// Parse a YYYY-MM-DD string as a local date (avoid UTC offset shifting to previous day)
const parseLocalDate = (value: string) => {
  if (!value) return new Date(NaN);
  const datePart = value.slice(0, 10);
  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d) return new Date(value);
  return new Date(y, m - 1, d);
};

const requestTypeConfig: Record<string, { label: string; color: string; dot: string }> = {
  "Service Call": { label: "Service Call", color: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  "New Client Pool Inspection": { label: "New Client Pool Inspection", color: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  "Paid Pool Inspection": { label: "Paid Pool Inspection", color: "bg-teal-50 text-teal-700 border-teal-200", dot: "bg-teal-500" },
  "Plaster and Tile Inspection": { label: "Plaster and Tile Inspection", color: "bg-indigo-50 text-indigo-700 border-indigo-200", dot: "bg-indigo-500" },
  "Repair": { label: "Repair", color: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500" },
  "Pool Startup": { label: "Pool Startup", color: "bg-purple-50 text-purple-700 border-purple-200", dot: "bg-purple-500" },
  "Filter Clean": { label: "Filter Clean", color: "bg-cyan-50 text-cyan-700 border-cyan-200", dot: "bg-cyan-500" },
};

// Statuses a user can pick manually.
//
// These MUST be values of the request_status enum. Two of the three previous
// entries -- "assessment_complete" and "archived" -- exist in no enum at all, so
// picking either raised Postgres 22P02 and the status silently never changed.
// ("archived" is real, but only for customer_status; "closed" is its equivalent
// here.) `converted` is omitted deliberately: it is set by the quote/job
// conversion flow, and letting someone set it by hand would claim a conversion
// that never happened. overdue/today/upcoming/unscheduled are derived for
// display and are likewise not selectable.
const MANUAL_STATUS_KEYS = ["new", "triaged", "scheduled", "closed", "cancelled"] as const;

const statusConfig: Record<string, { label: string; color: string }> = {
  new: { label: "New", color: "bg-blue-500" },
  triaged: { label: "Triaged", color: "bg-violet-500" },
  // Without this the status select printed the raw key 'scheduled', where the
  // list says 'Scheduled'.
  scheduled: { label: "Scheduled", color: "bg-purple-500" },
  closed: { label: "Closed", color: "bg-muted-foreground" },
  cancelled: { label: "Cancelled", color: "bg-destructive" },
  // Not an enum value -- kept only so any historic row carrying it still renders
  // a label rather than an empty badge.
  assessment_complete: { label: "Assessment Complete", color: "bg-emerald-500" },
  overdue: { label: "Overdue", color: "bg-destructive" },
  today: { label: "Today", color: "bg-amber-500" },
  upcoming: { label: "Upcoming", color: "bg-blue-400" },
  unscheduled: { label: "Unscheduled", color: "bg-amber-400" },
  converted: { label: "Converted", color: "bg-primary" },
  archived: { label: "Archived", color: "bg-muted-foreground" },
};

export default function RequestDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Read-only is decided by the role alone. usePermissions().isReadOnly also
  // covers technicians, who may update a work order, so it is not used here.
  const { user, role, isAdmin, isManager, isReporter } = useAuth();
  // Technicians are the only role limited to "reschedule only" — anyone else
  // the work order is assigned to (office, sales, repairman, contractor…) can
  // fully edit it, including linking the property.
  const {
    data: myAgentType,
    isError: agentTypeFailed,
    isPending: agentTypePending,
  } = useQuery({
    queryKey: ["own-agent-type", user?.id],
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      // DANGEROUS shape. This RPC decides whether the viewer is limited to
      // rescheduling. Unbound, a failed call returned data:null, `?? null`
      // passed it straight through, and `myAgentType === "technician"` came out
      // FALSE -- so a technician assigned to this work order was handed the
      // full edit form, including relinking the property to a different
      // customer. A permission gate must never fall OPEN on a failed read.
      // Called with NO argument on purpose. The RPC reads auth.uid() itself.
      // It used to take a _user_id and answer for whoever was named -- any user
      // in any company on the platform -- and this call site was the only thing
      // making that safe, by happening to pass the caller's own id. The
      // parameter still exists (defaulted, and it raises if it names anyone but
      // the caller) purely so the bundle deployed before 2026-08-31 keeps
      // working; nothing should pass it again.
      const { data, error } = await (supabase as any).rpc("get_own_agent_type");
      if (error) throw error;
      return (data as string | null) ?? null;
    },
  });
  const [editing, setEditing] = useState(false);
  const isMobile = useIsMobile();
  const [moreOpen, setMoreOpen] = useState(false);

  // Edit form state
  const [editTitle, setEditTitle] = useState("");
  const [editType, setEditType] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editAssignedTo, setEditAssignedTo] = useState("");
  const [editScheduledDate, setEditScheduledDate] = useState("");
  const [editScheduledTime, setEditScheduledTime] = useState("");

  // Location editing
  const [locMode, setLocMode] = useState<"existing" | "manual">("existing");
  const [editLocationId, setEditLocationId] = useState<string>("");
  const [ovName, setOvName] = useState("");
  const [ovAddress, setOvAddress] = useState("");
  const [ovCity, setOvCity] = useState("");
  const [ovState, setOvState] = useState("");
  const [ovZip, setOvZip] = useState("");

  const { data: request, isLoading } = useQuery({
    queryKey: ["request", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("work_orders")
        .select("*, customers(id, name, email, phone, status, address, city, state, zip, lead_pipeline_status), locations(id, name, address, city, state, zip, gate_code, notes, service_notes)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data as any;
    },
    enabled: !!id,
  });

  // What this work order already became. A work order converts once, and its
  // status alone cannot say so: Archive and the status select move it off
  // 'converted'. A failed read leaves the menu as it would be for an open work
  // order; the forms re-check just before they save, and that check refuses.
  const { data: conversions, isError: conversionsFailed } = useQuery({
    queryKey: workOrderKeys.conversions(id),
    queryFn: () => fetchWorkOrderConversions(id!),
    enabled: !!id,
  });

  // Live customer locations (for picker). Every pool of the client, archived
  // ones included: the edit form filters on render so the pool this work order
  // is already linked to stays listed (see the Saved select below).
  const { data: customerLocations = [] } = useQuery({
    queryKey: ["customer-locations-for-request", request?.customer_id],
    queryFn: async () => {
      const { data, error: locationsError } = await supabase
        .from("locations")
        .select("id, name, address, city, state, zip, active")
        .eq("customer_id", request.customer_id)
        .order("name");
      if (locationsError) throw locationsError;
      return data || [];
    },
    enabled: !!request?.customer_id,
  });

  const { data: assignee } = useQuery({
    queryKey: ["profile", request?.assigned_to],
    queryFn: async () => {
      const { data, error: assigneeError } = await supabase.from("profiles").select("full_name").eq("user_id", request.assigned_to).single();
      if (assigneeError) throw assigneeError;
      return data;
    },
    enabled: !!request?.assigned_to,
  });

  // Who created / last updated this work order
  const actorIds = [request?.created_by, request?.updated_by].filter(Boolean) as string[];
  const { data: actorMap } = useQuery({
    queryKey: ["request-actors", actorIds.sort().join(",")],
    enabled: actorIds.length > 0,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error: profilesError } = await supabase
        .from("profiles")
        .select("user_id, full_name")
        .in("user_id", actorIds);
      if (profilesError) throw profilesError;
      const m = new Map<string, string>();
      (data || []).forEach((p: any) => m.set(p.user_id, p.full_name || "—"));
      return m;
    },
  });
  const actorName = (uid?: string | null) =>
    uid ? actorMap?.get(uid) || "Unknown user" : "System";

  // Permissions: assignees can work the order; only the Technician role is
  // limited to rescheduling (no property linking / reassigning).
  const isAssignee = !!request?.assigned_to && request.assigned_to === user?.id;
  const isTechRole = myAgentType === "technician";
  // The assignee branch is only trusted once the role is actually KNOWN.
  // Throwing above stops a failed RPC being cached as `null`, and this stops
  // "not loaded yet" and "lookup failed" being read as "not a technician".
  // Admins and managers are unaffected -- their two flags do not depend on it.
  const agentTypeKnown = !agentTypePending && !agentTypeFailed;
  const canEdit = isAdmin || isManager || (isAssignee && agentTypeKnown && !isTechRole);
  const canReschedule = canEdit || isAssignee;

  const { data: agents = [] } = useQuery({
    queryKey: ["route-techs-for-assign"],
    queryFn: () => fetchRouteTechs(),
    staleTime: 1000 * 60 * 5,
  });

  const updateStatus = useMutation({
    mutationFn: async (newStatus: string) => {
      // Triage is the step between "a customer asked" and "we committed to
      // doing it". Recording who reviewed it and when is the entire value of
      // the state -- without it "triaged" is just a different colour of badge.
      // Stamped only on the first transition so re-triaging keeps the original
      // review time.
      const patch: Record<string, unknown> = { status: newStatus };
      if (newStatus === "triaged" && !request?.triaged_at) {
        patch.triaged_at = new Date().toISOString();
        patch.triaged_by = user?.id ?? null;
      }
      // .select("id"): a refused update is a zero-row success, and without the
      // rows read back a read-only seat's change was toasted "Status updated"
      // while nothing changed (handleDelete below had the same shape).
      const { data: changed, error } = await supabase
        .from("work_orders")
        .update(patch as any)
        .eq("id", id!)
        .select("id");
      if (error) throw error;
      if (!changed || changed.length === 0) throw new Error(NOTHING_CHANGED);
    },
    onSuccess: () => {
      invalidateWorkOrderRelated(queryClient, id);
      toast.success("Status updated");
    },
    onError: (e: any) =>
      toast.error("Couldn't update status", { description: e?.message || "Please try again." }),
  });

  const updateAssignedTo = useMutation({
    mutationFn: async (newUserId: string) => {
      const { data: changed, error } = await supabase
        .from("work_orders")
        .update({ assigned_to: newUserId || null })
        .eq("id", id!)
        .select("id");
      if (error) throw error;
      if (!changed || changed.length === 0) throw new Error(NOTHING_CHANGED);
    },
    onSuccess: () => {
      invalidateWorkOrderRelated(queryClient, id);
      queryClient.invalidateQueries({ queryKey: ["profile"] });
      toast.success("Tech assigned");
    },
    onError: (e: any) =>
      toast.error("Couldn't assign tech", { description: e?.message || "Please try again." }),
  });

  const saveEdits = async () => {
    // Checked before either branch: New Work Order refuses a time outside this
    // window, and neither an edit nor a technician's reschedule may slip one
    // past it.
    if (!serviceTimeInWindow(editScheduledTime)) {
      toast.error(SERVICE_TIME_WINDOW_MESSAGE);
      return;
    }
    // Technicians assigned to the order may only move its schedule.
    if (!canEdit) {
      const { data: changed, error } = await supabase
        .from("work_orders")
        .update({
          scheduled_date: editScheduledDate || null,
          scheduled_time: editScheduledTime || null,
        })
        .eq("id", id!)
        .select("id");
      if (error) {
        toast.error("Couldn't reschedule", { description: error.message });
      } else if (!changed || changed.length === 0) {
        toast.error("Couldn't reschedule", { description: NOTHING_CHANGED });
      } else {
        toast.success("Work order rescheduled");
        invalidateWorkOrderRelated(queryClient, id);
        setEditing(false);
      }
      return;
    }
    const override =
      locMode === "manual" && (ovAddress.trim() || ovName.trim())
        ? {
            name: ovName.trim() || null,
            address: ovAddress.trim() || null,
            city: ovCity.trim() || null,
            state: ovState.trim() || null,
            zip: ovZip.trim() || null,
          }
        : null;
    const { data: changed, error } = await supabase.from("work_orders").update({
      title: editTitle.trim() || request.title,
      work_order_type: editType || null,
      description: editDescription.trim() || null,
      assigned_to: editAssignedTo || null,
      scheduled_date: editScheduledDate || null,
      scheduled_time: editScheduledTime || null,
      // property_id, not location_id -- work_orders has no location_id column,
      // so saving an edit here returned PGRST204 and silently did nothing but
      // show "Failed to save changes". Same defect as the create form.
      property_id: locMode === "existing" ? (editLocationId || null) : null,
      location_override: override,
    }).eq("id", id!).select("id");
    if (error) {
      toast.error("Failed to save changes", { description: error.message });
    } else if (!changed || changed.length === 0) {
      toast.error("Failed to save changes", { description: NOTHING_CHANGED });
    } else {
      toast.success("Work order updated");
      invalidateWorkOrderRelated(queryClient, id);
      setEditing(false);
    }
  };

  const handleDelete = async () => {
    if (!request || !canDeleteWorkOrder({ role, userId: user?.id }, request)) {
      const isOwner = !!request?.created_by && user?.id === request.created_by;
      toast.error(
        !role || !WORK_ORDER_DELETE_ROLES.includes(role)
          ? "Only an owner, a manager or the office can delete a work order."
          : isOwner
          ? "This work order has been converted. Only an admin can delete it."
          : "Only the work order's owner or an admin can delete it."
      );
      return;
    }
    if (!confirm("Are you sure you want to delete this work order?")) return;
    // .select("id") because a refused delete is a zero-row SUCCESS in
    // Postgres. The guard above follows the database's role fence, but a
    // policy can still say no (the row changed hands, or the fence moved), and
    // without reading the rows back this toasted "Work order deleted" and
    // navigated away from a work order that was still there.
    const { data: deleted, error } = await supabase
      .from("work_orders")
      .delete()
      .eq("id", id!)
      .select("id");
    if (error) {
      toast.error("Failed to delete");
    } else if (!deleted || deleted.length === 0) {
      toast.error("You don't have permission to delete this work order.");
    } else {
      toast.success("Work order deleted");
      queryClient.removeQueries({ queryKey: ["request", id] });
      invalidateWorkOrderRelated(queryClient, id);
      navigate("/requests");
    }
  };

  const handleArchive = async () => {
    // Was "archived", which request_status does not define -- this button threw
    // 22P02 every time it was pressed. "closed" is the enum's equivalent.
    updateStatus.mutate("closed");
  };

  const startEditing = () => {
    setEditTitle(request.title || "");
    setEditType(request.work_order_type || "");
    setEditDescription(request.description || "");
    setEditAssignedTo(request.assigned_to || "");
    setEditScheduledDate(request.scheduled_date || "");
    setEditScheduledTime(request.scheduled_time || "");
    const ov = request.location_override;
    if (ov) {
      setLocMode("manual");
      setOvName(ov.name || "");
      setOvAddress(ov.address || "");
      setOvCity(ov.city || "");
      setOvState(ov.state || "");
      setOvZip(ov.zip || "");
      setEditLocationId("");
    } else {
      setLocMode("existing");
      // property_id: work_orders has no location_id, so this seeded "" and
      // every save, even a title-only edit, unlinked the work order's pool.
      setEditLocationId(request.property_id || "");
      setOvName(""); setOvAddress(""); setOvCity(""); setOvState(""); setOvZip("");
    }
    setEditing(true);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!request) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <p className="text-muted-foreground">Work order not found</p>
        <Button variant="outline" onClick={() => navigate(-1)}>Go Back</Button>
      </div>
    );
  }

  const customer = request.customers;
  const override = request.location_override as null | { name?: string; address?: string; city?: string; state?: string; zip?: string };
  const location = request.locations;
  const displayLocation = override
    ? { id: null as string | null, name: override.name || "Custom Location", address: override.address || "", city: override.city || "", state: override.state || "", zip: override.zip || "" }
    : location
    // No linked property: fall back to the customer/lead's own address.
    ?? (customer?.address
      ? {
          id: null as string | null,
          name: customer.name || "Customer address",
          address: customer.address || "",
          city: customer.city || "",
          state: customer.state || "",
          zip: customer.zip || "",
        }
      : null);
  const status = statusConfig[request.status] || { label: request.status, color: "bg-muted" };

  // A read-only seat writes nothing (the database's role fence refuses it), so
  // it is offered no control that writes.
  const canWrite = !isReporter;
  const canArchive = canWrite;
  const isConverted = isWorkOrderConverted(request.status, conversions);
  // Convert waits until what the work order became is known, so a converted
  // one never flashes the item. A failed read offers it; the form's own check
  // just before it saves is the fence and refuses.
  const conversionsKnown = conversions !== undefined || conversionsFailed;
  // QuoteCreate and QuoteDetail send anyone but an admin or a manager to
  // /home, so only they are offered the way to either.
  const canConvertToQuote = canWrite && canOpenQuotes(role) && conversionsKnown && !isConverted;
  const canConvertToJob = canWrite && conversionsKnown && !isConverted;
  const openQuotes = isConverted && canOpenQuotes(role) ? conversions?.quotes ?? [] : [];
  const openJobs = isConverted ? conversions?.jobs ?? [] : [];
  // Only a role the database lets delete a work order is offered Delete.
  const canDelete = canWrite && canDeleteWorkOrder({ role, userId: user?.id }, request);
  const hasConvertItems = canConvertToQuote || canConvertToJob || openQuotes.length > 0 || openJobs.length > 0;
  const quoteLabel = (q: { quote_number: number | null }) => (q.quote_number != null ? `Open Quote #${q.quote_number}` : "Open Quote");
  const jobLabel = (j: { job_number: number | null }) => (j.job_number != null ? `Open Job #${j.job_number}` : "Open Job");

  const copyPhone = (phone: string) => {
    navigator.clipboard.writeText(phone);
    toast.success("Phone number copied");
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title="Work Order"
        subtitle={request.title || "Untitled"}
        showBack
      />

      <div className="px-3 py-3 flex flex-col gap-3 w-full">
        {/* Action buttons row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {request.work_order_type && requestTypeConfig[request.work_order_type] && (
              <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${requestTypeConfig[request.work_order_type].color}`}>
                <span className={`h-2 w-2 rounded-full ${requestTypeConfig[request.work_order_type].dot}`} />
                {requestTypeConfig[request.work_order_type].label}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 ml-auto">
            {isMobile ? (
              <>
                {/* The sheet has no Print, so with nothing else to offer (a
                    read-only seat) there is no More at all. */}
                {(hasConvertItems || canArchive || canDelete) && (
                  <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setMoreOpen(true)}>
                    <MoreHorizontal className="h-4 w-4" /> More
                  </Button>
                )}
                <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
                  <SheetContent side="bottom" className="rounded-t-2xl pb-[calc(1rem+env(safe-area-inset-bottom))]">
                    <SheetHeader className="text-left">
                      <SheetTitle>Work Order Actions</SheetTitle>
                    </SheetHeader>
                    <div className="mt-3 flex flex-col">
                      {canConvertToQuote && (
                        <Button
                          variant="ghost"
                          className="justify-start h-12 text-base"
                          onClick={() => { setMoreOpen(false); navigate(workOrderConvertPath("quote", request)); }}
                        >
                          <FileText className="h-5 w-5 mr-3" /> Convert to Quote
                        </Button>
                      )}
                      {canConvertToJob && (
                        <Button
                          variant="ghost"
                          className="justify-start h-12 text-base"
                          onClick={() => { setMoreOpen(false); navigate(workOrderConvertPath("job", request)); }}
                        >
                          <Briefcase className="h-5 w-5 mr-3" /> Convert to Job
                        </Button>
                      )}
                      {openQuotes.map((q) => (
                        <Button
                          key={q.id}
                          variant="ghost"
                          className="justify-start h-12 text-base"
                          onClick={() => { setMoreOpen(false); navigate(`/quotes/${q.id}`); }}
                        >
                          <FileText className="h-5 w-5 mr-3" /> {quoteLabel(q)}
                        </Button>
                      ))}
                      {openJobs.map((j) => (
                        <Button
                          key={j.id}
                          variant="ghost"
                          className="justify-start h-12 text-base"
                          onClick={() => { setMoreOpen(false); navigate(`/jobs/${j.id}`); }}
                        >
                          <Briefcase className="h-5 w-5 mr-3" /> {jobLabel(j)}
                        </Button>
                      ))}
                      {canArchive && (
                        <Button
                          variant="ghost"
                          className="justify-start h-12 text-base"
                          onClick={() => { setMoreOpen(false); handleArchive(); }}
                        >
                          <Archive className="h-5 w-5 mr-3" /> Archive
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          className="justify-start h-12 text-base text-destructive hover:text-destructive"
                          onClick={() => { setMoreOpen(false); handleDelete(); }}
                        >
                          <Trash2 className="h-5 w-5 mr-3" /> Delete
                        </Button>
                      )}
                    </div>
                  </SheetContent>
                </Sheet>
              </>
            ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1.5">
                  <MoreHorizontal className="h-4 w-4" /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {canConvertToQuote && (
                  <DropdownMenuItem onClick={() => navigate(workOrderConvertPath("quote", request))}>
                    <FileText className="h-4 w-4 mr-2" /> Convert to Quote
                  </DropdownMenuItem>
                )}
                {canConvertToJob && (
                  <DropdownMenuItem onClick={() => navigate(workOrderConvertPath("job", request))}>
                    <Briefcase className="h-4 w-4 mr-2" /> Convert to Job
                  </DropdownMenuItem>
                )}
                {openQuotes.map((q) => (
                  <DropdownMenuItem key={q.id} onClick={() => navigate(`/quotes/${q.id}`)}>
                    <FileText className="h-4 w-4 mr-2" /> {quoteLabel(q)}
                  </DropdownMenuItem>
                ))}
                {openJobs.map((j) => (
                  <DropdownMenuItem key={j.id} onClick={() => navigate(`/jobs/${j.id}`)}>
                    <Briefcase className="h-4 w-4 mr-2" /> {jobLabel(j)}
                  </DropdownMenuItem>
                ))}
                {hasConvertItems && <DropdownMenuSeparator />}
                {canArchive && (
                  <DropdownMenuItem onClick={handleArchive}>
                    <Archive className="h-4 w-4 mr-2" /> Archive
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => window.print()}>
                  <Printer className="h-4 w-4 mr-2" /> Print
                </DropdownMenuItem>
                {canDelete && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={handleDelete} className="text-destructive focus:text-destructive">
                      <Trash2 className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            )}

            {canReschedule && !editing && (
              <Button size="sm" onClick={startEditing} className="gap-1.5">
                <Edit2 className="h-4 w-4" /> {canEdit ? "Edit" : "Reschedule"}
              </Button>
            )}
          </div>
        </div>


        {/* Edit mode */}
        {editing && canReschedule && (
          <Card className="rounded-2xl border-primary/30 bg-primary/5">
            <CardContent className="p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-foreground">
                  {canEdit ? "Edit Work Order" : "Reschedule Work Order"}
                </h3>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    <X className="h-4 w-4 mr-1" /> Cancel
                  </Button>
                  <Button size="sm" onClick={saveEdits}>
                    <Check className="h-4 w-4 mr-1" /> Save
                  </Button>
                </div>
              </div>

              {canEdit && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Title</Label>
                  <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="h-10" />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Work Order Type</Label>
                  <Select value={editType} onValueChange={setEditType}>
                    <SelectTrigger className="h-10">
                      <SelectValue placeholder="Select type..." />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(requestTypeConfig).map(([key, cfg]) => (
                        <SelectItem key={key} value={key}>
                          <span className="flex items-center gap-2">
                            <span className={`h-2 w-2 rounded-full ${cfg.dot}`} />
                            {cfg.label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              )}

              {canEdit && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block">Description / Work Needed</Label>
                <Textarea value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="min-h-[100px]" />
              </div>
              )}

              {canEdit && (
              <div className="max-w-sm">
                <Label className="text-xs text-muted-foreground mb-1 block">Assigned Tech</Label>
                <Select value={editAssignedTo} onValueChange={setEditAssignedTo}>
                  <SelectTrigger className="h-10">
                    <SelectValue placeholder="Assign later" />
                  </SelectTrigger>
                  <SelectContent>
                    {agents.map((a) => (
                      <SelectItem key={a.user_id} value={a.user_id}>{a.full_name || "Unnamed"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Scheduled Date</Label>
                  <Input type="date" value={editScheduledDate} onChange={(e) => setEditScheduledDate(e.target.value)} className="h-10" />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Scheduled Time</Label>
                  <Input
                    type="time"
                    step={60}
                    min={SERVICE_TIME_WINDOW.min}
                    max={SERVICE_TIME_WINDOW.max}
                    value={editScheduledTime}
                    onChange={(e) => setEditScheduledTime(e.target.value)}
                    className="h-10"
                  />
                </div>
              </div>

              {canEdit && (
              <div className="space-y-3 pt-3 border-t border-border">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold text-foreground uppercase tracking-wide">Location</Label>
                  <div className="flex items-center rounded-md border border-border overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => setLocMode("existing")}
                      className={`px-2.5 py-1 ${locMode === "existing" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"}`}
                    >Saved</button>
                    <button
                      type="button"
                      onClick={() => setLocMode("manual")}
                      className={`px-2.5 py-1 border-l border-border ${locMode === "manual" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"}`}
                    >Manual</button>
                  </div>
                </div>

                {locMode === "existing" ? (
                  <div>
                    <Select value={editLocationId || "none"} onValueChange={(v) => setEditLocationId(v === "none" ? "" : v)}>
                      <SelectTrigger className="h-10">
                        <SelectValue placeholder="Pick a location..." />
                      </SelectTrigger>
                      <SelectContent>
                        {customer?.address && (
                          <SelectItem value="none">
                            {customer.status === "lead" ? "Lead address" : "Customer address"}: {[customer.address, customer.city, customer.state].filter(Boolean).join(", ")}
                          </SelectItem>
                        )}
                        {/* An archived pool is not offered for a new link, as in
                            New Work Order and JobCreate. The pool this work order
                            already points at stays listed, marked, or the select
                            would go blank and a title-only edit would read as
                            unlinking it. */}
                        {customerLocations
                          .filter((l) => l.active !== false || l.id === request.property_id)
                          .map((l) => (
                            <SelectItem key={l.id} value={l.id}>
                              {l.name}{l.active === false ? " (archived)" : ""} — {[l.address, l.city, l.state].filter(Boolean).join(", ") || "no address"}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                    <p className="text-[11px] text-muted-foreground mt-1">Updates only reflect on this work order. Source records are untouched.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Input placeholder="Location name (optional)" value={ovName} onChange={(e) => setOvName(e.target.value)} className="h-10" />
                    <AddressAutocomplete
                      value={ovAddress}
                      onChange={setOvAddress}
                      onSelect={(d) => {
                        setOvAddress(d.address || "");
                        setOvCity(d.city || "");
                        setOvState(d.state || "");
                        setOvZip(d.zip || "");
                      }}
                      placeholder="Street address"
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <Input placeholder="City" value={ovCity} onChange={(e) => setOvCity(e.target.value)} className="h-10 col-span-1" />
                      <Input placeholder="ST" value={ovState} onChange={(e) => setOvState(formatState(e.target.value))} maxLength={2} className="h-10" />
                      <Input placeholder="ZIP" value={ovZip} onChange={(e) => setOvZip(formatZip(e.target.value))} maxLength={5} className="h-10" />
                    </div>
                    <p className="text-[11px] text-muted-foreground">Manual address is saved only on this work order.</p>
                  </div>
                )}
              </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Customer / Location / Status */}
        {!editing && (customer || displayLocation) && (
          <Card className="rounded-2xl md:order-3">
            <CardContent className="p-3 divide-y divide-border">
            {customer && (
            <div className="space-y-2 pb-3">
              <button
                className="flex items-center gap-2.5 w-full text-left"
                onClick={() => navigate(customer.status === 'lead' ? `/lead/${customer.id}` : `/customer/${customer.id}`)}
              >
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <User className="h-4 w-4 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-sm text-foreground truncate">{customer.name}</p>
                </div>
              </button>
              <div className="flex flex-wrap items-center gap-1.5">
                {customer.phone && (
                <>
                  <a
                    href={`quo://dial?number=${encodeURIComponent(customer.phone)}`}
                    className="inline-flex items-center gap-1.5 text-xs text-primary font-medium px-2.5 py-1 rounded-md bg-primary/10 hover:bg-primary/20 transition-colors"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    {customer.phone}
                  </a>
                  <button onClick={() => copyPhone(customer.phone)} className="h-7 w-7 rounded hover:bg-muted text-muted-foreground flex items-center justify-center">
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </>
                )}
                {customer.email && (
                <a href={`mailto:${customer.email}`} className="inline-flex items-center gap-1.5 text-xs text-primary font-medium px-2.5 py-1 rounded-md bg-primary/10 hover:bg-primary/20 transition-colors max-w-full truncate">
                  <Mail className="h-3.5 w-3.5" />
                  <span className="truncate">{customer.email}</span>
                </a>
                )}
              </div>
            </div>
            )}

            {displayLocation && (
            <div className="space-y-2 py-3">
              <button
                className="flex items-center gap-2.5 w-full text-left"
                onClick={() => displayLocation && (displayLocation as any).id && navigate(`/location/${(displayLocation as any).id}`)}
                disabled={!((displayLocation as any).id)}
              >
                <div className="h-8 w-8 rounded-full bg-accent/50 flex items-center justify-center shrink-0">
                  <MapPin className="h-4 w-4 text-accent-foreground" />
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-sm text-foreground truncate">
                    {displayLocation.name}
                    {override && <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-amber-600">Custom</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">{[displayLocation.address, displayLocation.city, displayLocation.state, displayLocation.zip].filter(Boolean).join(", ") || "No address on file"}</p>
                </div>
              </button>
              {(() => {
                const loc: any = displayLocation;
                const gate = loc?.gate_code;
                const notes = loc?.notes || loc?.service_notes;
                if (!gate && !notes) return null;
                return (
                  <div className="space-y-1.5">
                    {gate && (
                      <p className="text-xs">
                        <span className="text-muted-foreground">Gate Code: </span>
                        <span className="font-semibold text-amber-600">{gate}</span>
                      </p>
                    )}
                    {notes && (
                      <p className="text-xs whitespace-pre-wrap text-foreground">
                        <span className="text-muted-foreground">Notes: </span>{notes}
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>
            )}

            </CardContent>
          </Card>
        )}

        

        {/* Details */}
        {!editing && (
        <Card className="rounded-2xl md:order-6">
          <CardContent className="p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
              <div className="flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="font-medium">{format(parseLocalDate(request.requested_date), "MMM d, yyyy")}</span>
              </div>
              {request.scheduled_date && (
                <div className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="font-medium">
                    {format(parseLocalDate(request.scheduled_date), "MMM d, yyyy")}
                    {request.scheduled_time && ` · ${request.scheduled_time.slice(0, 5)}`}
                  </span>
                </div>
              )}
            </div>

            {agents.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Assigned:</span>
                {canEdit ? (
                  <Select value={request.assigned_to || "unassigned"} onValueChange={(v) => updateAssignedTo.mutate(v === "unassigned" ? "" : v)}>
                    <SelectTrigger className="h-8 text-xs min-w-[140px]">
                      <SelectValue placeholder="Assign later" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                      {agents.map((a) => (
                        <SelectItem key={a.user_id} value={a.user_id}>{a.full_name || "Unnamed"}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="text-sm font-medium">
                    {agents.find((a) => a.user_id === request.assigned_to)?.full_name || "Unassigned"}
                  </span>
                )}
              </div>
            )}

            {request.description && (
              <div className="pt-2 border-t border-border">
                <p className="text-sm text-foreground whitespace-pre-wrap">{request.description}</p>
              </div>
            )}
          </CardContent>
        </Card>
        )}

        {/* Status */}
        <div className="md:order-5">
          {!editing && !canWrite && (
            // A read-only seat sees the status, not a select that can only fail.
            <div className="w-full h-10 rounded-2xl border border-border bg-muted flex items-center justify-center text-sm font-semibold">
              {statusConfig[request.status]?.label ?? request.status}
            </div>
          )}
          {!editing && canWrite && (
            <Select value={MANUAL_STATUS_KEYS.includes(request.status as any) ? request.status : ""} onValueChange={(v) => updateStatus.mutate(v)}>
              <SelectTrigger
                className={cn(
                  "w-full font-semibold h-10 text-sm rounded-2xl",
                  request.status === "assessment_complete" || request.status === "converted"
                    ? "bg-emerald-100 border-emerald-500 text-emerald-900 hover:bg-emerald-200 focus:ring-emerald-500 dark:bg-emerald-500/20 dark:border-emerald-500/60 dark:text-emerald-200"
                    : "bg-amber-100 border-amber-400 text-amber-900 hover:bg-amber-200 focus:ring-amber-400 dark:bg-amber-500/20 dark:border-amber-500/60 dark:text-amber-200"
                )}
              >
                {/* 'converted' is not a status anyone picks, so it has no item
                    to show; say it rather than "Change status". */}
                <SelectValue placeholder={request.status === "converted" ? "Converted" : "Change status"} />
              </SelectTrigger>
              <SelectContent>
                {MANUAL_STATUS_KEYS.map((key) => (
                  <SelectItem key={key} value={key}>{statusConfig[key]?.label || key}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* Photos */}
        {!editing && (
          <div className="md:order-4">
            <RequestPhotos
              requestId={request.id}
              locationId={request.property_id || null}
              location={displayLocation as any}
            />
          </div>
        )}

        {/* Type-specific fields */}
        <div className="md:order-7">
          {!editing && (
            <WorkOrderCustomFields requestId={request.id} requestType={(request as any).work_order_type || null} />
          )}
        </div>

        {/* Work Order Notes */}
        <div className="md:order-8">
          {!editing && (
            <WorkOrderNotes requestId={id!} />
          )}
        </div>


        {/* Timestamps */}
        <div className="text-xs text-muted-foreground text-center space-y-0.5 pt-2 pb-6 md:order-9">
          <p>
            Created {format(new Date(request.created_at), "MMM d, yyyy 'at' h:mm a")}
            {" · by "}<span className="text-foreground font-medium">{actorName(request.created_by)}</span>
          </p>
          {/* Names someone only when the work order records who changed it.
              Until the held migration adding work_orders.updated_by is
              applied the column does not exist, and after it updated_by is
              null for a row last changed by the service role, the portal or
              cron, or before the trigger existed. Neither case means
              "System", which is what every footer used to say. */}
          <p>
            Updated {format(new Date(request.updated_at), "MMM d, yyyy 'at' h:mm a")}
            {request.updated_by && (
              <>
                {" · by "}<span className="text-foreground font-medium">{actorName(request.updated_by)}</span>
              </>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
