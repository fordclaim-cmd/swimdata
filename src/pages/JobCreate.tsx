import { useState, useMemo, useEffect, useRef } from "react";
import { logActivity } from "@/lib/activity-log";
import { useIsMobile } from "@/hooks/use-mobile";
import { useTelHref } from "@/hooks/use-phone-href";
import { useNavigate, useSearchParams, Link } from "react-router-dom";

import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import type { Database } from "@/integrations/supabase/types";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { Wrench, Plus, Trash2, Clock, ChevronDown, Mail, MessageSquare, Copy, X, MapPin, Phone as PhoneIcon, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import ProductServicePicker from "@/components/ProductServicePicker";
import LineItemPickerSheet from "@/components/LineItemPickerSheet";
import { useProductsServices, useInvalidateProductsServices, productPrice } from "@/hooks/use-products-services";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import CustomerCombobox from "@/components/CustomerCombobox";
import { reportDbError } from "@/lib/db-errors";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { fetchRouteTechs } from "@/lib/route-techs";
import { invalidateWorkOrderRelated } from "@/lib/query-keys";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface LineItem {
  id: string;
  name: string;
  description: string;
  quantity: number;
  unit_cost: number;
  unit_price: number;
}

const TIME_OPTIONS = Array.from({ length: 28 }, (_, i) => {
  const hour = Math.floor(i / 2) + 6;
  const min = i % 2 === 0 ? "00" : "30";
  const time24 = `${hour.toString().padStart(2, "0")}:${min}`;
  const ampm = hour >= 12 ? "PM" : "AM";
  const h12 = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
  return { value: time24, label: `${h12}:${min} ${ampm}` };
});

const jobTypeLabels: Record<string, string> = {
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
  pool_startup: "Pool Startup",
  weekly_maintenance: "Weekly Maintenance",
  biweekly_maintenance: "Bi-Weekly Maintenance",
  triweekly_maintenance: "Tri-Weekly Maintenance",
};

// Ranged, not one shot: PostgREST answers with at most 1000 rows, so a plain
// select silently cut both pickers off partway through the alphabet and a job
// could not be booked for anyone after that. Secondary .order("id") keeps the
// page boundaries stable when two rows share a name.
const fetchJobCustomers = () =>
  paginateAll<any>((from, to) =>
    supabase.from("customers").select("id, name, email, phone, address, city, state, zip").order("name").order("id").range(from, to)
  );

const fetchJobLocations = () =>
  paginateAll<any>((from, to) =>
    supabase.from("locations").select("id, name, address, city, state, zip, customer_id").eq("active", true).order("name").order("id").range(from, to)
  );

/** Joins labels into "clients and properties" / "clients, properties and the team list". */
function listSentence(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export default function JobCreate() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { toast } = useToast();

  const editId = searchParams.get("edit") || "";
  const cloneId = searchParams.get("clone") || "";
  const isEditMode = !!editId;
  const preselectedCustomerId = searchParams.get("customer") || "";
  const preselectedLocationId = searchParams.get("location") || "";
  const requestId = searchParams.get("requestId") || "";
  const quoteId = searchParams.get("quoteId") || "";
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [customerId, setCustomerId] = useState(preselectedCustomerId);
  const [locationId, setLocationId] = useState(preselectedLocationId);
  const [jobType, setJobType] = useState<"one-off" | "recurring">("one-off");
  const [jobSubType, setJobSubType] = useState("");
  const [priority, setPriority] = useState("normal");
  const [teamMembers, setTeamMembers] = useState<string[]>([]);
  const [salespersonId, setSalespersonId] = useState("");
  const [teamPopoverOpen, setTeamPopoverOpen] = useState(false);

  // Schedule
  const [scheduledDate, setScheduledDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [endDate, setEndDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [scheduleLater, setScheduleLater] = useState(false);
  const [anytime, setAnytime] = useState(false);

  // Billing
  const [remindInvoice, setRemindInvoice] = useState(true);

  // Line items
  const [lineItems, setLineItems] = useState<LineItem[]>([
    { id: crypto.randomUUID(), name: "", description: "", quantity: 1, unit_cost: 0, unit_price: 0 },
  ]);
  const [addLineItemOpen, setAddLineItemOpen] = useState(false);

  const queryClient = useQueryClient();

  // Products/services for line item search
  const { data: products = [] } = useProductsServices();
  const invalidateProducts = useInvalidateProductsServices();

  const saveNewProduct = useMutation({
    mutationFn: async ({ name, description, unitCost }: { name: string; description: string; unitCost: number }) => {
      const { error } = await supabase.from("products_services").insert({ name, description: description || null, unit_cost: unitCost || null, unit_price_cents: Math.round((unitCost || 0) * 100) });
      if (error) throw error;
    },
    onSuccess: () => invalidateProducts(),
  });

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Three independent reads under three keys of their own.
  //
  // This screen used to make one Promise.all under the single key
  // "jobs-form-data" -- a key src/pages/Jobs.tsx ALSO uses, for a queryFn that
  // returns only { agents }. Whichever screen mounted first won the cache
  // entry, so opening /jobs and clicking "New Job" within the five-minute
  // staleTime handed JobCreate the jobs-list shape: formData.customers was
  // undefined, the client picker rendered "No customers found" on a tenant
  // with 232 active clients, and -- measured in the browser and in edge_logs
  // -- the screen issued no /rest/v1/customers request at all, so there was
  // nothing to find in the logs either. Saving then posted customer_id: ""
  // into a uuid column.
  //
  // Two things keep that from coming back: keys that name this screen and its
  // payload, and three separate queries, so a failure in the assignee list
  // cannot empty the client picker. Never key a query on data it does not
  // fully describe.
  const customersQuery = useQuery({
    queryKey: ["job-create", "customers"],
    queryFn: fetchJobCustomers,
    enabled: !!user,
    staleTime: 1000 * 60 * 5,
  });
  const locationsQuery = useQuery({
    queryKey: ["job-create", "locations", "active"],
    queryFn: fetchJobLocations,
    enabled: !!user,
    staleTime: 1000 * 60 * 5,
  });
  const agentsQuery = useQuery({
    queryKey: ["job-create", "assignable-staff"],
    queryFn: () => fetchRouteTechs(),
    enabled: !!user,
    staleTime: 1000 * 60 * 5,
  });

  const customers = customersQuery.data || [];
  const locations = locationsQuery.data || [];
  const agents = agentsQuery.data || [];

  // The user gets a sentence; whoever has to debug this gets the raw error.
  useEffect(() => {
    if (customersQuery.error) console.error("Couldn't load clients for the job form", customersQuery.error);
    if (locationsQuery.error) console.error("Couldn't load properties for the job form", locationsQuery.error);
    if (agentsQuery.error) console.error("Couldn't load assignable staff for the job form", agentsQuery.error);
  }, [customersQuery.error, locationsQuery.error, agentsQuery.error]);

  const failedReads: { label: string; refetch: () => void; error: unknown }[] = [];
  if (customersQuery.isError) failedReads.push({ label: "your clients", refetch: () => { void customersQuery.refetch(); }, error: customersQuery.error });
  if (locationsQuery.isError) failedReads.push({ label: "properties", refetch: () => { void locationsQuery.refetch(); }, error: locationsQuery.error });
  if (agentsQuery.isError) failedReads.push({ label: "the team list", refetch: () => { void agentsQuery.refetch(); }, error: agentsQuery.error });

  // Visible, retryable, and specific about which read broke. Without this a
  // thrown fetch was indistinguishable from a tenant that has no clients.
  const readErrorBanner = failedReads.length > 0 ? (
    <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5">
      <QueryErrorState
        variant="inline"
        title={`Couldn't load ${listSentence(failedReads.map((f) => f.label))}`}
        error={failedReads[0].error}
        onRetry={() => failedReads.forEach((f) => f.refetch())}
      />
    </div>
  ) : null;

  // Prefill from source work order (Convert-to-Job flow)
  const { data: sourceRequest } = useQuery({
    queryKey: ["source-request-for-job", requestId],
    queryFn: async () => {
      const { data, error: workOrdersError } = await supabase
        .from("work_orders")
        .select("id, title, description, customer_id, property_id")
        .eq("id", requestId)
        .single();
      if (workOrdersError) throw workOrdersError;
      return data;
    },
    enabled: !!requestId,
  });

  useEffect(() => {
    if (!sourceRequest) return;
    setTitle((prev) => prev || sourceRequest.title || "");
    setInstructions((prev) => prev || sourceRequest.description || "");
    setCustomerId((prev) => prev || sourceRequest.customer_id || "");
    setLocationId((prev) => prev || sourceRequest.property_id || "");
  }, [sourceRequest]);

  // Load job data for edit/clone mode
  const sourceId = editId || cloneId;
  const { data: sourceJob } = useQuery({
    queryKey: ["job-source", sourceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("jobs")
        .select("*")
        .eq("id", sourceId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!sourceId,
  });

  // Pre-fill form when source job loads
  useEffect(() => {
    if (!sourceJob || loaded) return;
    setTitle(sourceJob.title || "");
    setCustomerId(sourceJob.customer_id || "");
    setLocationId(sourceJob.property_id || "");
    setPriority(sourceJob.priority || "normal");
    setTeamMembers(sourceJob.assigned_agent_id ? [sourceJob.assigned_agent_id] : []);
    setSalespersonId(sourceJob.created_by || "");
    if (sourceJob.scheduled_date) {
      setScheduledDate(sourceJob.scheduled_date);
    }
    setScheduleLater(false);
    if (sourceJob.scheduled_time) {
      setStartTime(sourceJob.scheduled_time);
    }
    setAnytime(false);
    const jt = sourceJob.job_type || "service_call";
    if (["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"].includes(jt)) {
      setJobType("recurring");
    } else {
      setJobType("one-off");
    }
    setJobSubType(jt);
    if (sourceJob.estimated_cost) {
      setLineItems([{
        id: crypto.randomUUID(),
        name: sourceJob.title || "",
        description: sourceJob.description || "",
        quantity: 1,
        unit_cost: Number(sourceJob.actual_cost) || 0,
        unit_price: Number(sourceJob.estimated_cost) || 0,
      }]);
    }
    setLoaded(true);
  }, [sourceJob, loaded]);

  const filteredLocations = customerId
    ? locations.filter((l) => l.customer_id === customerId)
    : locations;

  const selectedCustomer = customers.find(c => c.id === customerId);
  const customerPhoneHref = useTelHref(selectedCustomer?.phone);
  const selectedLocation = locations.find(l => l.id === locationId);

  const toggleTeamMember = (id: string) => {
    if (teamMembers.includes(id)) {
      setTeamMembers(teamMembers.filter(m => m !== id));
    } else if (teamMembers.length < 4) {
      setTeamMembers([...teamMembers, id]);
    }
  };
  const removeTeamMember = (id: string) => setTeamMembers(teamMembers.filter(m => m !== id));

  const updateLineItem = (id: string, field: keyof LineItem, value: any) => {
    setLineItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const removeLineItem = (id: string) => {
    if (lineItems.length <= 1) return;
    setLineItems((prev) => prev.filter((item) => item.id !== id));
  };

  const addLineItem = () => {
    setLineItems((prev) => [
      ...prev,
      { id: crypto.randomUUID(), name: "", description: "", quantity: 1, unit_cost: 0, unit_price: 0 },
    ]);
  };

  const totalCost = useMemo(
    () => lineItems.reduce((sum, item) => sum + item.quantity * item.unit_cost, 0),
    [lineItems]
  );
  const totalPrice = useMemo(
    () => lineItems.reduce((sum, item) => sum + item.quantity * item.unit_price, 0),
    [lineItems]
  );

  const mapJobSubType = () => {
    if (jobSubType) return jobSubType;
    return "service_call";
  };

  const handleDelete = async () => {
    if (!editId) return;
    const confirmed = window.confirm("Are you sure you want to delete this job? This action cannot be undone.");
    if (!confirmed) return;
    setDeleting(true);
    const { error } = await supabase.from("jobs").update({ deleted_at: new Date().toISOString() }).eq("id", editId);
    setDeleting(false);
    if (error) {
      toast({
        title: "Couldn't delete this job",
        description: reportDbError("job delete", error, {
          fallback: "The job wasn't deleted. Please try again.",
        }),
        variant: "destructive",
      });
    } else {
      toast({ title: "Job deleted" });
      await queryClient.invalidateQueries({ queryKey: ["jobs"] });
      navigate("/jobs");
    }
  };

  const handleSave = async () => {
    if (!title.trim()) {
      toast({ title: "Title is required", variant: "destructive" });
      return;
    }

    // jobs.customer_id is a uuid, and customerId is "" until someone picks a
    // client. Sending the empty string produced `invalid input syntax for type
    // uuid: ""` on screen — a database sentence in a place a person reads. The
    // guard belongs here rather than at the insert: by the time Postgres
    // objects, the only honest thing left to say is "something went wrong".
    if (!customerId) {
      toast({
        title: "Choose a client for this job",
        description: "Pick the client this job is for, then save again.",
        variant: "destructive",
      });
      return;
    }

    setSaving(true);
    const finalDate = scheduleLater ? null : scheduledDate || null;
    const finalStartTime = scheduleLater || anytime ? null : startTime || null;

    const jobData = {
      title,
      description: lineItems.filter((li) => li.description).map((li) => li.description).join("\n") || null,
      customer_id: customerId,
      property_id: locationId || null,
      assigned_agent_id: teamMembers[0] || null,
      job_type: mapJobSubType(),
      priority: priority as Database["public"]["Enums"]["job_priority"],
      scheduled_date: finalDate,
      scheduled_time: finalStartTime,
      estimated_cost: totalPrice || null,
      actual_cost: totalCost || null,
      status: (finalDate ? "scheduled" : "unscheduled") as Database["public"]["Enums"]["job_status"],
      // Where this job came from. Previously the id was read off the URL, used
      // to prefill the form and to flip the source to "converted", and then
      // thrown away -- so a request was marked converted with no record of what
      // it became. Nothing could navigate either direction and no conversion
      // reporting was possible, while jobs.work_order_id sat permanently null.
      // Only set on create: re-editing a job must not rewrite its origin.
      ...(!isEditMode && requestId ? { work_order_id: requestId } : {}),
      ...(!isEditMode && quoteId ? { quote_id: quoteId } : {}),
    };

    let error;
    if (isEditMode) {
      const result = await supabase.from("jobs").update(jobData).eq("id", editId);
      error = result.error;
    } else {
      const result = await supabase.from("jobs").insert({
        ...jobData,
        created_by: user?.id,
      });
      error = result.error;
    }

    setSaving(false);

    if (error) {
      toast({
        title: isEditMode ? "Couldn't update this job" : "Couldn't create this job",
        description: reportDbError(isEditMode ? "job update" : "job create", error, {
          fallback: "The job wasn't saved. Please try again.",
        }),
        variant: "destructive",
      });
      return;
    }

    toast({ title: isEditMode ? "Job updated" : "Job created" });
    logActivity({ action: isEditMode ? "updated" : "created", entityType: "job", entityId: isEditMode ? editId : undefined, entityLabel: title || "Job" });
    await queryClient.invalidateQueries({ queryKey: ["jobs"] });
    if (isEditMode) await queryClient.invalidateQueries({ queryKey: ["job", editId] });

    if (!isEditMode && requestId) {
      await supabase.from("work_orders").update({ status: "converted" as any }).eq("id", requestId);
      invalidateWorkOrderRelated(queryClient, requestId);
    }
    if (isEditMode) {
      navigate(`/jobs/${editId}`);
    } else {
      navigate("/jobs");
    }
  };

  // ─── Edit Mode Layout (Jobber style) ───────────────────────────────
  if (isEditMode) {
    return (
      <div className="min-h-screen mobile-keyboard-safe-page bg-background pb-[calc(7rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
        {/* Mobile sticky header */}
        <div className="lg:hidden sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="p-1">
            <X className="h-5 w-5 text-foreground" />
          </button>
          <span className="text-lg font-bold text-foreground">Edit Job</span>
        </div>

        <div className="w-full px-4 md:px-8 pt-4 lg:pt-8">
          {readErrorBanner}
          {/* Main card */}
          <div className="bg-card border border-border rounded-lg p-6 mb-6">
            {/* Title: "Job for [Customer]" */}
            <h1 className="text-xl font-bold text-foreground mb-5">
              Job for {selectedCustomer?.name || "Client"}
            </h1>

            {/* Two-column: left = title/instructions, right = job details */}
            <div className="grid grid-cols-1 md:grid-cols-[1fr_300px] gap-6 mb-6">
              {/* Left column */}
              <div className="space-y-3">
                <div>
                  <Label className="text-xs text-muted-foreground">Title</Label>
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Instructions</Label>
                  <Textarea
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    placeholder="Instructions"
                    className="min-h-[80px]"
                  />
                </div>
              </div>

              {/* Right column: Job details */}
              <div className="space-y-3">
                <p className="text-sm font-semibold text-foreground">Job details</p>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Job number</span>
                  <span className="font-medium">#{sourceJob?.job_number || "—"}</span>
                </div>
                <Separator />
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Job type</span>
                  <button
                    className="text-primary hover:underline text-sm font-medium"
                    onClick={() => {
                      const el = document.getElementById("job-type-section");
                      el?.scrollIntoView({ behavior: "smooth" });
                    }}
                  >
                    {jobType === "one-off" ? "One-off Job" : "Recurring Job"}
                  </button>
                </div>
                <Separator />
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Salesperson</span>
                  <div>
                    {salespersonId ? (
                      <span className="inline-flex items-center gap-1.5 bg-muted px-2.5 py-1 rounded-full text-xs font-medium">
                        <span className="h-5 w-5 rounded-full bg-primary/20 text-primary flex items-center justify-center text-[10px] font-bold">
                          {(agents.find(a => a.user_id === salespersonId)?.full_name || "").split(" ").map(n => n[0]).join("")}
                        </span>
                        {agents.find(a => a.user_id === salespersonId)?.full_name}
                        <button onClick={() => setSalespersonId("")} className="ml-0.5 hover:text-destructive">
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ) : (
                      <Select value="" onValueChange={setSalespersonId}>
                        <SelectTrigger className="h-8 w-40 text-xs">
                          <SelectValue placeholder="Select" />
                        </SelectTrigger>
                        <SelectContent>
                          {agents.map(a => (
                            <SelectItem key={a.user_id} value={a.user_id}>{a.full_name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <Separator className="mb-5" />

            {/* Property address + Contact details */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Property address</p>
                {selectedLocation ? (
                  <div className="flex items-start gap-1.5 text-sm">
                    <MapPin className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <div>
                      <p>{selectedLocation.address}</p>
                      {selectedLocation.city && (
                        <p>{selectedLocation.city}{selectedLocation.state ? `, ${selectedLocation.state}` : ""} {selectedLocation.zip || ""}</p>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">No property assigned</p>
                )}
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Contact details</p>
                <div className="space-y-1 text-sm">
                  {selectedCustomer?.phone && (
                    <a href={customerPhoneHref} className="text-primary hover:underline block">{selectedCustomer.phone}</a>
                  )}

                  {selectedCustomer?.email && (
                    <a href={`mailto:${selectedCustomer.email}`} className="text-primary hover:underline block">{selectedCustomer.email}</a>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Schedule */}
          <div className="bg-card border border-border rounded-lg p-6 mb-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-foreground">Schedule</h2>
            </div>

            {!scheduleLater && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
                  <div>
                    <Label className="text-xs text-muted-foreground">Start date</Label>
                    <Input type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">End date</Label>
                    <Input type="date" value={endDate || scheduledDate} onChange={(e) => setEndDate(e.target.value)} />
                  </div>
                </div>

                <div className="mb-4">
                  <Label className="text-xs text-muted-foreground">Times</Label>
                  <div className="flex gap-3 max-w-xs">
                    <Input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      disabled={anytime}
                      placeholder="Start time"
                      className="h-9"
                    />
                    <Input
                      type="time"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      disabled={anytime}
                      placeholder="End time"
                      className="h-9"
                    />
                  </div>
                </div>
              </>
            )}

            <div className="flex flex-wrap gap-6 mb-4">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={scheduleLater} onCheckedChange={(v) => setScheduleLater(!!v)} />
                Schedule later
              </label>
              {!scheduleLater && (
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox checked={anytime} onCheckedChange={(v) => setAnytime(!!v)} />
                  Add an unscheduled visit to the calendar
                </label>
              )}
            </div>
          </div>

          {/* Team */}
          <div className="bg-card border border-border rounded-lg p-6 mb-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold text-foreground">Team</h2>
              {teamMembers.length < 4 && (
                <Popover open={teamPopoverOpen} onOpenChange={setTeamPopoverOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 border-primary text-primary text-xs gap-1">
                      <Plus className="h-3.5 w-3.5" /> Assign
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56 p-0" align="end">
                    <div className="px-3 py-2 border-b border-border">
                      <p className="text-sm font-semibold text-foreground">Select team</p>
                    </div>
                    <div className="max-h-60 overflow-y-auto py-1">
                      {agents.map(a => {
                        const selected = teamMembers.includes(a.user_id);
                        return (
                          <button
                            key={a.user_id}
                            type="button"
                            className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-muted/50 transition-colors text-left text-sm"
                            onClick={() => toggleTeamMember(a.user_id)}
                          >
                            <div className={cn(
                              "h-4.5 w-4.5 rounded border flex items-center justify-center shrink-0",
                              selected ? "bg-primary border-emerald-600" : "border-border"
                            )} style={{ width: 18, height: 18 }}>
                              {selected && <Check className="h-3 w-3 text-white" />}
                            </div>
                            <span className="text-foreground">{a.full_name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
            {teamMembers.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {teamMembers.map(memberId => {
                  const member = agents.find(a => a.user_id === memberId);
                  if (!member) return null;
                  return (
                    <span key={memberId} className="inline-flex items-center gap-1.5 bg-muted px-3 py-1.5 rounded-full text-sm font-medium">
                      <span className="h-6 w-6 rounded-full bg-primary/20 text-primary flex items-center justify-center text-[10px] font-bold">
                        {member.full_name.split(" ").map(n => n[0]).join("")}
                      </span>
                      {member.full_name}
                      <button onClick={() => removeTeamMember(memberId)} className="ml-1 hover:text-destructive">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No users are currently assigned</p>
            )}
          </div>

          {/* Invoicing + Job forms row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-6">
            <div className="bg-card border border-border rounded-lg p-6">
              <h2 className="text-lg font-bold text-foreground mb-3">Invoicing</h2>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={remindInvoice} onCheckedChange={(v) => setRemindInvoice(!!v)} />
                Remind me to invoice when I close the job
              </label>
            </div>
            <div className="bg-card border border-border rounded-lg p-6">
              <h2 className="text-lg font-bold text-foreground mb-3">Job forms</h2>
              <p className="text-sm text-muted-foreground">No job forms created</p>
            </div>
          </div>

          {/* Line Items */}
          <div className="bg-card border border-border rounded-lg p-6 mb-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-foreground">Line Items</h2>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={addLineItem} className="gap-1.5">
                  New Line Item
                </Button>
              </div>
            </div>

            {lineItems.map((item, idx) => (
              <JobLineItemRow
                key={item.id}
                item={item}
                isOnly={lineItems.length <= 1}
                products={products}
                onUpdate={(field, value) => updateLineItem(item.id, field, value)}
                onRemove={() => removeLineItem(item.id)}
                onSaveNewProduct={(name, desc, cost) => saveNewProduct.mutate({ name, description: desc, unitCost: cost })}
              />
            ))}

            <div className="flex items-center justify-between">
              <button onClick={addLineItem} className="text-primary text-sm font-medium hover:underline">
                New Line Item
              </button>
              <div className="text-sm text-right space-y-1">
                <div className="flex justify-end gap-8">
                  <span className="text-muted-foreground">Total cost</span>
                  <span className="font-medium text-foreground w-24">${totalCost.toFixed(2)}</span>
                </div>
                <div className="flex justify-end gap-8">
                  <span className="font-bold text-foreground">Total price</span>
                  <span className="font-bold text-foreground w-24">${totalPrice.toFixed(2)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Spacer for mobile sticky footer */}
          {isMobile && <div className="h-20" />}

          {/* Footer */}
          <div className={cn(
            "flex items-center gap-3",
            isMobile
              ? "fixed left-0 right-0 z-40 mobile-keyboard-safe-footer bg-card border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-2px_10px_0_hsl(210_20%_50%/0.08)]"
              : "pb-8"
          )}>
            <Button variant="link" className="text-destructive hover:text-destructive/80 px-0" onClick={handleDelete} disabled={deleting}>
              {deleting ? "Deleting..." : "Delete"}
            </Button>
            <Button variant="outline" onClick={() => navigate(-1)}>
              Cancel
            </Button>
            <div className="flex ml-auto">
              <Button onClick={handleSave} disabled={saving} className="gap-1.5">
                {saving ? "Saving..." : "Update Job"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ─── Create Mode Layout ────────────────────────────────────────────
  return (
    <div className="min-h-screen mobile-keyboard-safe-page bg-background pb-[calc(7rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
      {/* Mobile sticky header */}
      <div className="lg:hidden sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="p-1">
          <X className="h-5 w-5 text-foreground" />
        </button>
        <span className="text-lg font-bold text-foreground">New Job</span>
      </div>

      <div className="w-full px-4 md:px-8 pt-4 lg:pt-8">
        {readErrorBanner}
        {/* Header */}
        <div className="border-t-4 border-primary rounded-t-lg" />
        <div className="bg-card border border-t-0 border-border rounded-b-lg p-6 mb-6">
          <div className="flex items-center gap-2 mb-6">
            <Wrench className="h-5 w-5 text-primary" />
            <h1 className="text-xl font-bold text-foreground">New Job</h1>
          </div>

          {/* Title */}
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className="mb-4 text-base" />

          {/* Client + Property row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
            <CustomerCombobox
              customers={customers}
              value={customerId}
              onValueChange={(v) => { setCustomerId(v); setLocationId(""); }}
              placeholder="Select a client"
              loading={customersQuery.isLoading}
              error={customersQuery.error}
              onRetry={() => customersQuery.refetch()}
            />
            {filteredLocations.length > 0 && (
              <Select value={locationId} onValueChange={setLocationId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select property" />
                </SelectTrigger>
                <SelectContent>
                  {filteredLocations.map((l) => (
                    <SelectItem key={l.id} value={l.id}>{l.name} — {l.address}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Job # + Salesperson row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-2">
            <div>
              <Label className="text-xs text-muted-foreground">Job #</Label>
              <Input value="Auto-generated" disabled className="h-9 bg-muted/30 text-muted-foreground" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Salesperson</Label>
              <Select value={teamMembers[0] || ""} onValueChange={(v) => setTeamMembers(prev => [v, ...prev.slice(1)])}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Select salesperson" />
                </SelectTrigger>
                <SelectContent>
                  {agents.map((a) => (
                    <SelectItem key={a.user_id} value={a.user_id}>{a.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Priority */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-2">
            <div>
              <Label className="text-xs text-muted-foreground">Priority</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="normal">Normal</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Job Type */}
        <div id="job-type-section" className="bg-card border border-border rounded-lg p-6 mb-6">
          <h2 className="text-lg font-bold text-foreground mb-3">Job type</h2>
          <div className="flex gap-1 mb-4">
            <button
              onClick={() => setJobType("one-off")}
              className={`px-4 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                jobType === "one-off" ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground border-border hover:bg-muted"
              }`}
            >
              One-off
            </button>
            <button
              onClick={() => setJobType("recurring")}
              className={`px-4 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                jobType === "recurring" ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground border-border hover:bg-muted"
              }`}
            >
              Recurring
            </button>
          </div>
          {jobType === "recurring" && (
            <div>
              <Label className="text-xs text-muted-foreground">Frequency</Label>
              <Select value={jobSubType} onValueChange={setJobSubType}>
                <SelectTrigger className="max-w-xs">
                  <SelectValue placeholder="Select frequency..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="weekly_maintenance">Weekly Maintenance</SelectItem>
                  <SelectItem value="biweekly_maintenance">Bi-Weekly Maintenance</SelectItem>
                  <SelectItem value="triweekly_maintenance">Tri-Weekly Maintenance</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {/* Schedule */}
        <div className="bg-card border border-border rounded-lg p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-foreground">Schedule</h2>
          </div>

          {!scheduleLater && (
            <>
              <p className="text-sm text-muted-foreground mb-3">
                Total visits 1 &nbsp;|&nbsp; On {scheduledDate ? format(new Date(scheduledDate + "T12:00:00"), "MMM d, yyyy") : "—"}
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                <div>
                  <Label className="text-xs text-muted-foreground">Start date</Label>
                  <Input type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} />
                </div>
                {!anytime && (
                  <>
                    <div>
                      <Label className="text-xs text-muted-foreground">Start time</Label>
                      <Select value={startTime} onValueChange={setStartTime}>
                        <SelectTrigger>
                          <SelectValue placeholder="Start time">
                            {startTime ? (
                              <span className="flex items-center gap-1.5">
                                <Clock className="h-3.5 w-3.5" />
                                {TIME_OPTIONS.find((t) => t.value === startTime)?.label || startTime}
                              </span>
                            ) : (
                              <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> Start time</span>
                            )}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {TIME_OPTIONS.map((t) => (
                            <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">End time</Label>
                      <Select value={endTime} onValueChange={setEndTime}>
                        <SelectTrigger>
                          <SelectValue placeholder="End time">
                            {endTime ? (
                              <span className="flex items-center gap-1.5">
                                <Clock className="h-3.5 w-3.5" />
                                {TIME_OPTIONS.find((t) => t.value === endTime)?.label || endTime}
                              </span>
                            ) : (
                              <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> End time</span>
                            )}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {TIME_OPTIONS.map((t) => (
                            <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}
                <div>
                  <Label className="text-xs text-muted-foreground">Assign</Label>
                  <Select value={teamMembers[0] || ""} onValueChange={(v) => toggleTeamMember(v)}>
                    <SelectTrigger><SelectValue placeholder="Assign" /></SelectTrigger>
                    <SelectContent>
                      {agents.map((a) => (
                        <SelectItem key={a.user_id} value={a.user_id}>{a.full_name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </>
          )}

          <div className="flex flex-wrap gap-6 mb-4">
            <div className="flex items-center gap-2">
              <Checkbox id="schedule-later" checked={scheduleLater} onCheckedChange={(v) => setScheduleLater(!!v)} />
              <Label htmlFor="schedule-later" className="text-sm cursor-pointer">Schedule later</Label>
            </div>
            {!scheduleLater && (
              <div className="flex items-center gap-2">
                <Checkbox id="anytime" checked={anytime} onCheckedChange={(v) => setAnytime(!!v)} />
                <Label htmlFor="anytime" className="text-sm cursor-pointer">Anytime</Label>
              </div>
            )}
          </div>
        </div>

        {/* Billing */}
        <div className="bg-card border border-border rounded-lg p-6 mb-6">
          <h2 className="text-lg font-bold text-foreground mb-3">Billing</h2>
          <div className="flex items-center gap-2">
            <Checkbox id="remind-invoice" checked={remindInvoice} onCheckedChange={(v) => setRemindInvoice(!!v)} />
            <Label htmlFor="remind-invoice" className="text-sm cursor-pointer">Remind me to invoice when I close this job</Label>
          </div>
        </div>

        {/* Product / Service */}
        <div className="bg-card border border-border rounded-lg p-6 mb-6">
          <h2 className="text-lg font-bold text-foreground mb-4">Product / Service</h2>

          {lineItems.map((item) => (
            <JobLineItemRow
              key={item.id}
              item={item}
              isOnly={lineItems.length <= 1}
              products={products}
              onUpdate={(field, value) => updateLineItem(item.id, field, value)}
              onRemove={() => removeLineItem(item.id)}
              onSaveNewProduct={(name, desc, cost) => saveNewProduct.mutate({ name, description: desc, unitCost: cost })}
            />
          ))}

          {isMobile ? (
            <>
            <div className="flex items-center justify-between py-2">
              <h3 className="text-[15px] font-bold text-foreground">Line items</h3>
              <button onClick={() => setAddLineItemOpen(true)} className="p-1"><Plus className="h-5 w-5 text-primary" /></button>
            </div>
            <LineItemPickerSheet
              open={addLineItemOpen}
              onOpenChange={setAddLineItemOpen}
              onItemsSelected={(items) => {
                setLineItems((prev) => [
                  ...prev.filter(li => li.name),
                  ...items.map(item => ({
                    id: crypto.randomUUID(),
                    name: item.description,
                    description: item.detailDescription,
                    quantity: item.quantity,
                    unit_cost: item.unit_amount,
                    unit_price: item.unit_amount,
                  })),
                ]);
              }}
            />
            </>
          ) : (
            <div className="flex gap-2">
              <Button variant="default" size="sm" onClick={addLineItem} className="gap-1.5">
                <Plus className="h-3.5 w-3.5" /> Add Line Item
              </Button>
              <ProductServicePicker
                onSelect={(product) => {
                  setLineItems((prev) => [
                    ...prev,
                    {
                      id: crypto.randomUUID(),
                      name: product.name,
                      description: product.description || "",
                      quantity: 1,
                      unit_cost: Number(product.unit_cost) || 0,
                      unit_price: productPrice(product),
                    },
                  ]);
                }}
              />
            </div>
          )}

          <div className="mt-4 border-t border-border pt-3 space-y-1 text-sm text-right">
            <div className="flex justify-end gap-8">
              <span className="text-muted-foreground">Total cost</span>
              <span className="font-medium text-foreground w-24">${totalCost.toFixed(2)}</span>
            </div>
            <div className="flex justify-end gap-8">
              <span className="font-bold text-foreground">Total price</span>
              <span className="font-bold text-foreground w-24">${totalPrice.toFixed(2)}</span>
            </div>
          </div>
        </div>

        {/* Spacer for mobile sticky footer */}
        {isMobile && <div className="h-20" />}

        {/* Footer */}
        <div className={cn(
          "flex items-center gap-3",
          isMobile
            ? "fixed left-0 right-0 z-40 mobile-keyboard-safe-footer bg-card border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-2px_10px_0_hsl(210_20%_50%/0.08)]"
            : "pb-8"
        )}>
          <Button variant="outline" onClick={() => navigate(-1)}>Cancel</Button>
          <div className="flex ml-auto">
            <Button onClick={handleSave} disabled={saving} className="rounded-r-none gap-1.5">
              {saving ? "Saving..." : "Save Job"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button disabled={saving} className="rounded-l-none border-l border-primary-foreground/20 px-2">
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Save and...</div>
                <DropdownMenuItem onClick={handleSave} className="gap-2 cursor-pointer">
                  <Copy className="h-4 w-4 text-muted-foreground" /> Create Another
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleSave} className="gap-2 cursor-pointer">
                  <Mail className="h-4 w-4 text-muted-foreground" /> Email Booking Confirmation
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleSave} className="gap-2 cursor-pointer">
                  <MessageSquare className="h-4 w-4 text-muted-foreground" /> Text Booking Confirmation
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── Job Line Item Row with Product Search ─── */
function JobLineItemRow({
  item, isOnly, products, onUpdate, onRemove, onSaveNewProduct,
}: {
  item: LineItem; isOnly: boolean;
  products: { id: string; name: string; description: string | null; type: string; unit_cost: number | null; unit_price?: number | null }[];
  onUpdate: (field: keyof LineItem, value: any) => void;
  onRemove: () => void;
  onSaveNewProduct: (name: string, description: string, unitCost: number) => void;
}) {
  const [nameOpen, setNameOpen] = useState(false);
  const nameRef = useRef<HTMLDivElement>(null);

  const filteredProducts = useMemo(() => {
    if (!item.name.trim()) return products;
    const q = item.name.toLowerCase();
    return products.filter(p => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q));
  }, [products, item.name]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (nameRef.current && !nameRef.current.contains(e.target as Node)) setNameOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div className="mb-6 border border-border rounded-lg p-4">
      <div className="grid grid-cols-12 gap-2 items-end">
        <div className="col-span-4" ref={nameRef}>
          <Label className="text-xs text-muted-foreground">Name</Label>
          <div className="relative">
            <Input
              value={item.name}
              onChange={(e) => { onUpdate("name", e.target.value); setNameOpen(true); }}
              onFocus={() => setNameOpen(true)}
              placeholder="Search or type product/service name"
            />
            {nameOpen && (item.name.trim() || filteredProducts.length > 0) && (
              <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-popover border border-border rounded-lg shadow-lg max-h-60 overflow-y-auto">
                {filteredProducts.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-muted/50 transition-colors flex items-center justify-between gap-2"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onUpdate("name", p.name);
                      onUpdate("description", p.description || "");
                      onUpdate("unit_price", productPrice(p));
                      onUpdate("unit_cost", Number(p.unit_cost) || 0);
                      setNameOpen(false);
                    }}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">{p.name}</p>
                      {p.description && <p className="text-xs text-muted-foreground truncate">{p.description}</p>}
                    </div>
                    <span className="text-xs font-medium text-foreground shrink-0">${productPrice(p).toFixed(2)}</span>
                  </button>
                ))}
                {item.name.trim() && !products.some(p => p.name.toLowerCase() === item.name.trim().toLowerCase()) && (
                  <button
                    type="button"
                    className="w-full text-left px-3 py-2.5 hover:bg-muted/50 transition-colors flex items-center gap-2 border-t border-border text-primary font-medium text-sm"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onSaveNewProduct(item.name.trim(), item.description, item.unit_cost);
                      setNameOpen(false);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create new item
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="col-span-1">
          <Label className="text-xs text-muted-foreground">Quantity</Label>
          <Input
            type="number" min={1} value={item.quantity}
            onChange={(e) => onUpdate("quantity", parseInt(e.target.value) || 1)}
          />
        </div>
        <div className="col-span-2">
          <Label className="text-xs text-muted-foreground">Unit cost</Label>
          <Input
            type="number" step="0.01" min={0} value={item.unit_cost || ""}
            onChange={(e) => onUpdate("unit_cost", parseFloat(e.target.value) || 0)}
            placeholder="$0.00"
          />
        </div>
        <div className="col-span-2">
          <Label className="text-xs text-muted-foreground">Unit price</Label>
          <Input
            type="number" step="0.01" min={0} value={item.unit_price || ""}
            onChange={(e) => onUpdate("unit_price", parseFloat(e.target.value) || 0)}
            placeholder="$0.00"
          />
        </div>
        <div className="col-span-2">
          <Label className="text-xs text-muted-foreground">Total</Label>
          <div className="h-9 flex items-center text-sm font-medium text-foreground px-3 bg-muted/30 rounded-md border border-input">
            ${(item.quantity * item.unit_price).toFixed(2)}
          </div>
        </div>
        <div className="col-span-1 flex justify-center">
          {!isOnly && (
            <Button variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-destructive" onClick={onRemove}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      <div className="mt-2">
        <Label className="text-xs text-muted-foreground">Description</Label>
        <Textarea
          value={item.description}
          onChange={(e) => onUpdate("description", e.target.value)}
          placeholder="Description"
          rows={2}
        />
      </div>
      {!isOnly && (
        <div className="flex justify-end mt-2">
          <button onClick={onRemove} className="text-destructive text-sm hover:underline">Delete</button>
        </div>
      )}
    </div>
  );
}
