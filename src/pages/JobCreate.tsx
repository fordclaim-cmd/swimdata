import { useState, useMemo, useEffect, useRef } from "react";
import { logActivity } from "@/lib/activity-log";
import { useIsMobile } from "@/hooks/use-mobile";
import { useTelHref } from "@/hooks/use-phone-href";
import { useLocation, useNavigate, useSearchParams, Link } from "react-router-dom";

import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import type { Database } from "@/integrations/supabase/types";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { Wrench, Plus, Trash2, Clock, ChevronDown, Mail, MessageSquare, Copy, X, MapPin, Phone as PhoneIcon, Check, AlertTriangle, Loader2, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import ProductServicePicker from "@/components/ProductServicePicker";
import LineItemPickerSheet from "@/components/LineItemPickerSheet";
import { useProductsServices, useInvalidateProductsServices, productCost, productPrice } from "@/hooks/use-products-services";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import CustomerCombobox from "@/components/CustomerCombobox";
import { reportDbError } from "@/lib/db-errors";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { fetchRouteTechs } from "@/lib/route-techs";
import {
  catalogRowFromJobLine,
  jobDescriptionOnSave,
  jobMoneyCentsOnSave,
  jobStatusOnSave,
  summaryLineFromJob,
} from "@/lib/job-form";
import { jobTeam, leadOnSave, teamRowChanges } from "@/lib/job-team";
import { invalidateWorkOrderRelated } from "@/lib/query-keys";
import { checkWorkOrderConvertible } from "@/lib/work-order-convertible";
import { uuidParam } from "@/lib/work-order-rules";
import { JOB_ACTION_UNAVAILABLE } from "@/components/job/job-action-reasons";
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

/**
 * The Salesperson control, shared by the edit and create layouts.
 *
 * The two layouts used to render this differently and only one of them was
 * honest. Edit showed a chip that read "Unknown" when the saved id resolved to
 * no profile; create showed a bare <Select>, which renders NOTHING for a value
 * that matches no <SelectItem> while still holding that value. So a ?clone= of
 * a job whose salesperson is no longer in the picker (left the company, profile
 * row not returned) looked like "no salesperson chosen" and then saved the id
 * anyway. One component now, so a screen cannot show blank over a value it is
 * about to write.
 *
 * Clone keeps the id rather than clearing it: on the ordinary clone -- the id
 * resolves and the name is right there -- clearing would throw away a true fact
 * about the work being copied. The fix is to make the value visible, not to
 * delete it.
 */
function SalespersonField({
  value,
  onChange,
  options,
  placeholder,
  triggerClassName,
}: {
  value: string;
  onChange: (id: string) => void;
  options: { id: string; fullName: string }[];
  placeholder: string;
  triggerClassName?: string;
}) {
  const selected = options.find((s) => s.id === value) ?? null;

  if (!value) {
    return (
      <Select value="" onValueChange={onChange}>
        <SelectTrigger className={triggerClassName}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((s) => (
            <SelectItem key={s.id} value={s.id}>{s.fullName}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 bg-muted px-2.5 py-1 rounded-full text-xs font-medium">
      <span className="h-5 w-5 rounded-full bg-primary/20 text-primary flex items-center justify-center text-[10px] font-bold">
        {(selected?.fullName || "").split(" ").map((n) => n[0]).join("")}
      </span>
      {/* A saved salesperson whose profile is not in the picker still has a
          name to answer for. "Unknown" is the honest one; blank would read as
          nobody. */}
      {selected?.fullName || "Unknown"}
      <button type="button" onClick={() => onChange("")} className="ml-0.5 hover:text-destructive">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

/**
 * Every navigation to /jobs/new mounts a fresh form, keyed by the location.
 * The route keeps the same component instance across its own navigations, so
 * without this "Save and Create Another" (and the notices' "Start a blank job")
 * would land on a form still holding the last job's title, lines and any
 * request or quote prefill. Nothing typed for one job carries into the next.
 */
export default function JobCreate() {
  const location = useLocation();
  return <JobCreateForm key={location.key} />;
}

function JobCreateForm() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const { user, isAdmin, isManager } = useAuth();
  const { toast } = useToast();

  const editId = searchParams.get("edit") || "";
  const cloneId = searchParams.get("clone") || "";
  const isEditMode = !!editId;
  // Changing an EXISTING job is for admins and managers, the same rule as the
  // job page's Edit Job. This route used to hand any role the full editor from
  // a typed URL, with Save and Delete. Creating and copying stay open to staff:
  // a technician converts a work order to a job and makes a similar job from
  // the field.
  const canManage = isAdmin || isManager;
  const editRefused = isEditMode && !canManage;
  // uuidParam: a stale or typed link can carry customer=null, and the string
  // 'null' passed the client check and failed at the insert as a bad uuid.
  const preselectedCustomerId = uuidParam(searchParams.get("customer"));
  const preselectedLocationId = uuidParam(searchParams.get("location"));
  const requestId = searchParams.get("requestId") || "";
  const quoteId = searchParams.get("quoteId") || "";
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [customerId, setCustomerId] = useState(preselectedCustomerId);
  const [locationId, setLocationId] = useState(preselectedLocationId);
  // Jobs are one-off only, so there is no one-off/recurring switch any more.
  // `jobSubType` survives because it carries an EXISTING job's job_type through
  // an edit or a clone; dropping it would silently rewrite a legacy
  // weekly_maintenance job to "service_call" the first time someone saved it.
  const [jobSubType, setJobSubType] = useState("");
  const [priority, setPriority] = useState("normal");
  const [teamMembers, setTeamMembers] = useState<string[]>([]);
  const [salespersonId, setSalespersonId] = useState("");
  const [teamPopoverOpen, setTeamPopoverOpen] = useState(false);

  // Schedule. A job stores a start date and a start time and nothing else; the
  // End date, End time and "Remind me to invoice" controls this form used to
  // show were never saved and nothing reads them (JB-13).
  const [scheduledDate, setScheduledDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [startTime, setStartTime] = useState("");
  const [scheduleLater, setScheduleLater] = useState(false);
  const [anytime, setAnytime] = useState(false);

  // Line items
  const [lineItems, setLineItems] = useState<LineItem[]>([
    { id: crypto.randomUUID(), name: "", description: "", quantity: 1, unit_cost: 0, unit_price: 0 },
  ]);
  const [addLineItemOpen, setAddLineItemOpen] = useState(false);

  const queryClient = useQueryClient();

  // Products/services for line item search
  const { data: products = [] } = useProductsServices();
  const invalidateProducts = useInvalidateProductsServices();

  // "Create new item" saves the line the office typed, at its PRICE. It used to
  // send the line's cost as the catalog price, so every later pick of the item
  // billed the client at cost; catalogRowFromJobLine says more.
  const saveNewProduct = useMutation({
    mutationFn: async ({ name, description, unitCost, unitPrice }: { name: string; description: string; unitCost: number; unitPrice: number }) => {
      const row = catalogRowFromJobLine({ name, description, unitCost, unitPrice });
      // Keys spelled out rather than passing `row`, so the schema audit can
      // still check every column this writes.
      const { error } = await supabase.from("products_services").insert({
        name: row.name,
        description: row.description,
        type: row.type,
        unit_cost: row.unit_cost,
        unit_cost_cents: row.unit_cost_cents,
        unit_price_cents: row.unit_price_cents,
      });
      if (error) throw error;
    },
    onSuccess: (_data, { name }) => {
      invalidateProducts();
      toast({ title: "Saved to catalog", description: `"${name}" added to your products & services.` });
    },
    // The line stays on this job either way; only the catalog copy was refused,
    // which is by design for a technician. Without this the refusal was silent
    // and the item simply never turned up in the catalog.
    onError: (err) => {
      toast({
        title: "Kept on this job, but not saved to your catalog",
        description: reportDbError("JobCreate catalog insert", err),
        variant: "destructive",
      });
    },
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

  // fetchRouteTechs answers with profiles.USER_ID -- the auth id. But
  // jobs.salesperson_id is FK'd to profiles(company_id, id), and profiles.id is
  // a different column that merely HAPPENS to equal user_id on all 24 rows in
  // this database today. Writing the auth id straight into the column works
  // only for as long as that coincidence holds; the first profile whose two ids
  // differ turns every save into a foreign-key violation. Resolve, don't assume.
  const staffIdsQuery = useQuery({
    queryKey: ["job-create", "profile-ids"],
    queryFn: (): Promise<{ id: string; user_id: string | null }[]> =>
      paginateAll<{ id: string; user_id: string | null }>((from, to) =>
        supabase.from("profiles").select("id, user_id").order("id").range(from, to)
      ),
    enabled: !!user,
    staleTime: 1000 * 60 * 5,
  });

  const customers = customersQuery.data || [];
  const locations = locationsQuery.data || [];
  const agents = agentsQuery.data || [];

  const profileIdByUserId = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of staffIdsQuery.data || []) {
      if (p.user_id) map.set(p.user_id, p.id);
    }
    return map;
  }, [staffIdsQuery.data]);

  // The Salesperson picker's options, keyed on profiles.id -- the space
  // jobs.salesperson_id lives in. Anyone whose profile row did not come back is
  // left OUT rather than offered under an id the foreign key would reject: an
  // absent name is visible, a save that 23503s on submit is not.
  // Off agentsQuery.data, not the `agents` const above: `x || []` builds a new
  // array on every render, so depending on it would rebuild this list every
  // time and re-render the picker for nothing.
  const salespeople = useMemo(
    () =>
      (agentsQuery.data || [])
        .map((a) => ({ id: profileIdByUserId.get(a.user_id) ?? null, fullName: a.full_name }))
        .filter((o): o is { id: string; fullName: string } => !!o.id),
    [agentsQuery.data, profileIdByUserId]
  );

  // The user gets a sentence; whoever has to debug this gets the raw error.
  useEffect(() => {
    if (customersQuery.error) console.error("Couldn't load clients for the job form", customersQuery.error);
    if (locationsQuery.error) console.error("Couldn't load properties for the job form", locationsQuery.error);
    if (agentsQuery.error) console.error("Couldn't load assignable staff for the job form", agentsQuery.error);
    if (staffIdsQuery.error) console.error("Couldn't resolve staff profile ids for the job form", staffIdsQuery.error);
  }, [customersQuery.error, locationsQuery.error, agentsQuery.error, staffIdsQuery.error]);

  const failedReads: { label: string; refetch: () => void; error: unknown }[] = [];
  if (customersQuery.isError) failedReads.push({ label: "your clients", refetch: () => { void customersQuery.refetch(); }, error: customersQuery.error });
  if (locationsQuery.isError) failedReads.push({ label: "properties", refetch: () => { void locationsQuery.refetch(); }, error: locationsQuery.error });
  if (agentsQuery.isError) failedReads.push({ label: "the team list", refetch: () => { void agentsQuery.refetch(); }, error: agentsQuery.error });
  // Named separately from "the team list": this read is what makes the
  // Salesperson picker offer anyone at all, and its failure empties that one
  // control while the team picker beside it still works.
  if (staffIdsQuery.isError) failedReads.push({ label: "the salesperson list", refetch: () => { void staffIdsQuery.refetch(); }, error: staffIdsQuery.error });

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
  //
  // `isError` is destructured and BLOCKS below, it is not decoration, and
  // `deleted_at` arrives with `select("*")`. This read is the only thing on this
  // route that can say whether the job is in the trash, so throwing either fact
  // away is what let ?edit=<trashed id> prefill the whole form from a deleted
  // job and write straight back to it.
  const {
    data: sourceJob,
    isLoading: sourceJobLoading,
    isFetching: sourceJobFetching,
    isError: sourceJobReadFailed,
    refetch: refetchSourceJob,
  } = useQuery({
    queryKey: ["job-source", sourceId],
    queryFn: async () => {
      /* soft-delete-ok: reads deleted_at ON PURPOSE -- `trashedSource` below is what refuses ?edit= and ?clone= on a trashed job, and a fence would leave nothing able to tell */
      const { data, error } = await supabase
        .from("jobs")
        .select("*")
        .eq("id", sourceId)
        .single();
      if (error) throw error;
      return data;
    },
    // A form that is not shown is not filled from the job either, for the
    // reason the prefill below refuses a trashed one.
    enabled: !!sourceId && !editRefused,
    // Always the row as it is NOW. The edit form writes every field back, so
    // prefilling from a cached copy meant that reopening Edit Job within the
    // app-wide five minutes showed the pre-save values, and a second save put
    // them back over the first.
    staleTime: 0,
    refetchOnMount: "always",
  });

  /* ── THE TRASH FENCE ──────────────────────────────────────────────────────
   * JobDetail's banner tells the office that a job in the trash "can't be
   * scheduled, invoiced, edited or clocked against until it's restored", and
   * that page's own buttons honour it. THIS ROUTE DID NOT.
   * /jobs/new?edit=<trashed job id> loaded the deleted job into the form, and
   * the save below wrote back to that same row — retitling it, rescheduling it
   * and reassigning it while `deleted_at` stayed set. The job remained deleted
   * and changed anyway, which is the worst of both.
   *
   * ?clone= IS REFUSED TOO, deliberately. A clone never touches the trashed
   * row, so the write argument does not apply to it — but the reasons a job
   * lands in the trash (cancelled, duplicated, booked against the wrong client)
   * are exactly the reasons nobody should be stamping copies of it onto the
   * live schedule, and the copy carries no mark of where it came from. Whoever
   * clicks clone has almost always arrived from a stale tab or an old link and
   * does not know the source is gone. Restoring first costs one click and makes
   * that a decision somebody took rather than one the app took for them.
   *
   * The check lives HERE, where the id arrives, not on the buttons that link
   * here: a button is bypassed by typing the URL, this is not.
   */
  const trashedSource = !!sourceJob?.deleted_at;
  /** Blocked while the source job is trashed OR its state could not be read. */
  const sourceBlocked = !!sourceId && (trashedSource || sourceJobReadFailed);

  // The job's crew, for the edit form only. A job's team is its lead
  // (jobs.assigned_agent_id, what routes read) plus these rows; the form used
  // to show and save only the lead, so every chip after the first was dropped
  // and a crew added on the job page never appeared here. Fresh on every open,
  // for the reason the source read is. See src/lib/job-team.ts.
  const teamRowsQuery = useQuery({
    queryKey: ["job-create", "team", editId],
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await supabase
        .from("job_team_members")
        .select("agent_id")
        .eq("job_id", editId)
        .order("agent_id");
      if (error) throw error;
      return (data || []).map((r) => r.agent_id);
    },
    enabled: isEditMode && canManage,
    staleTime: 0,
    refetchOnMount: "always",
  });
  /**
   * The team as the edit form opened it. Save compares the chips against THIS,
   * not against a later read, because the chips were built from it.
   */
  const prefilledTeamRef = useRef<{ lead: string | null; rows: string[] } | null>(null);
  const teamRowsReady = teamRowsQuery.isSuccess && !teamRowsQuery.isFetching;

  // Pre-fill form when source job loads
  useEffect(() => {
    // Never prefill from a job that is in the trash. The form is not rendered
    // in that case, but a form that is merely hidden and already holds a
    // deleted job's client, price and schedule is one refactor away from
    // saving them.
    // Nor from a cached copy while the fresh read is still on its way.
    if (!sourceJob || loaded || sourceJob.deleted_at || sourceJobFetching) return;
    // The edit form's team comes from the crew rows too, so wait for them.
    if (isEditMode && !teamRowsReady) return;
    setTitle(sourceJob.title || "");
    setCustomerId(sourceJob.customer_id || "");
    setLocationId(sourceJob.property_id || "");
    setPriority(sourceJob.priority || "normal");
    if (isEditMode) {
      const rows = teamRowsQuery.data ?? [];
      prefilledTeamRef.current = { lead: sourceJob.assigned_agent_id, rows };
      setTeamMembers(jobTeam(sourceJob.assigned_agent_id, rows));
    } else {
      // A copy starts with the source's lead only, as it always has.
      setTeamMembers(sourceJob.assigned_agent_id ? [sourceJob.assigned_agent_id] : []);
    }
    // jobs.salesperson_id, NOT created_by. created_by means "who clicked Save",
    // so seeding the picker from it showed whoever opened the form as the
    // salesperson and re-asserted that guess on the next save.
    setSalespersonId(sourceJob.salesperson_id || "");
    if (sourceJob.scheduled_date) {
      setScheduledDate(sourceJob.scheduled_date);
    }
    // An undated job opens undated. Forcing this off booked every undated job
    // for today (the date field's default) on its first save, and a copy of an
    // undated job keeps the source's schedule like any other copy.
    setScheduleLater(!sourceJob.scheduled_date);
    if (sourceJob.scheduled_time) {
      setStartTime(sourceJob.scheduled_time);
    }
    setAnytime(false);
    // Carried through unchanged — including the legacy maintenance types — so
    // editing an old job does not rewrite what kind of job it was.
    setJobSubType(sourceJob.job_type || "service_call");
    // The description comes back through Instructions, which the save writes
    // first. It used to ride on the summary line instead, and only when the job
    // had a price, so a $0 job lost it on its first edit.
    setInstructions(sourceJob.description || "");
    // One line carrying the job's totals, keyed on cents and on the cost as
    // well as the price (summaryLineFromJob says why).
    const summary = summaryLineFromJob(sourceJob);
    if (summary) setLineItems([{ id: crypto.randomUUID(), ...summary }]);
    setLoaded(true);
  }, [sourceJob, loaded, sourceJobFetching, isEditMode, teamRowsReady, teamRowsQuery.data]);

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
    // Moving a job to the trash is admin-only, as bulk Trash and Restore are on
    // the Jobs list. The button is not rendered for anyone else; this is the
    // function that writes.
    if (!isAdmin) {
      toast({ title: "Only an admin can move a job to the trash", variant: "destructive" });
      return;
    }
    // It is a soft delete an admin can undo from the Trash view, so the
    // confirm says that instead of "cannot be undone".
    const confirmed = window.confirm("Move this job to the trash? An admin can restore it from the Trash view on Jobs.");
    if (!confirmed) return;
    setDeleting(true);
    // .select() for the same reason the save below has one, and with more at
    // stake: this is the write that PUTS a job in the trash. An RLS refusal
    // returns {data: [], error: null}, so without it the office would be told
    // "Job deleted" about a job that is still live, still on the route, and
    // still billable — the exact state every trash fence in this app assumes
    // cannot happen.
    const { data: deletedRows, error } = await supabase
      .from("jobs")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", editId)
      .select("id");
    setDeleting(false);
    if (error) {
      toast({
        title: "Couldn't delete this job",
        description: reportDbError("job delete", error, {
          fallback: "The job wasn't deleted. Please try again.",
        }),
        variant: "destructive",
      });
    } else if ((deletedRows?.length ?? 0) === 0) {
      console.error("[job delete] soft delete matched no rows", { jobId: editId });
      toast({
        title: "Couldn't delete this job",
        description:
          "Nothing changed — the job is still there. It may have been deleted already, or you may not have permission to delete it. Reload the job and try again.",
        variant: "destructive",
      });
    } else {
      toast({ title: "Job moved to the trash" });
      await queryClient.invalidateQueries({ queryKey: ["jobs"] });
      navigate("/jobs");
    }
  };

  // `next: "another"` is Save and Create Another: after a create it opens a
  // blank form instead of the Jobs list. Call sites pass options explicitly,
  // never the click event.
  const handleSave = async (opts: { next?: "another" } = {}) => {
    // The editor is not rendered for a role that may not edit jobs, but this is
    // the function that writes, so it refuses on its own.
    if (editRefused) {
      toast({ title: "You can't edit jobs", description: "Nothing was saved.", variant: "destructive" });
      return;
    }

    // Belt and braces. The render guard below means this form is not on screen
    // for a trashed or unreadable source job, but this is the function that
    // writes, and it must not depend on a `return` a few hundred lines away
    // surviving every future edit of this file.
    if (sourceBlocked) {
      toast({
        title: trashedSource ? "This job is in the trash" : "Couldn't check this job",
        description: trashedSource
          ? "Restore the job before editing or copying it. Nothing was saved."
          : "The job couldn't be read, so there's no way to tell whether it's in the trash. Nothing was saved — try again.",
        variant: "destructive",
      });
      return;
    }

    // Nor save an edit whose team was never loaded: the chips would be
    // compared against nothing, and rows the job has would be dropped.
    const prefilledTeam = prefilledTeamRef.current;
    if (isEditMode && (teamRowsQuery.isError || !prefilledTeam)) {
      toast({
        title: "Couldn't load the team for this job",
        description: "Nothing was saved. Reload the job and try again.",
        variant: "destructive",
      });
      return;
    }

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
    // A work order converts once. The detail page stops offering Convert, but a
    // stale tab, a second tab or a typed URL never sees that menu, so the work
    // order is read again here, just before the insert, with Save already
    // disabled so a double tap cannot pass the read twice. After the title and
    // client checks on purpose: a work order with no client asks for one first.
    if (!isEditMode && requestId) {
      const refusal = await checkWorkOrderConvertible("job", requestId);
      if (refusal) {
        setSaving(false);
        toast({ title: refusal.title, description: refusal.description, variant: "destructive" });
        return;
      }
    }
    const finalDate = scheduleLater ? null : scheduledDate || null;
    const finalStartTime = scheduleLater || anytime ? null : startTime || null;
    const money = jobMoneyCentsOnSave(lineItems);
    // Undefined leaves the job's status alone: the form has no status control,
    // so it only writes one for a new job, or when the office set or cleared
    // the date of a job that is still scheduled or unscheduled.
    const status = jobStatusOnSave(isEditMode ? sourceJob ?? null : null, finalDate);
    // The lead. On create it is the Assign select. On edit, leadOnSave keeps a
    // title-only save from moving anyone onto a route: a crew with no lead
    // (ScheduleVisitDialog writes those) is never promoted just by saving.
    const newLead =
      isEditMode && prefilledTeam
        ? leadOnSave(prefilledTeam.lead, jobTeam(prefilledTeam.lead, prefilledTeam.rows), teamMembers)
        : teamMembers[0] || null;

    const jobData = {
      title,
      // Instructions and the line descriptions. Instructions used to be
      // collected and thrown away, which lost a converted work order's
      // reported problem and anything typed into Edit Job.
      description: jobDescriptionOnSave(instructions, lineItems),
      customer_id: customerId,
      property_id: locationId || null,
      assigned_agent_id: newLead,
      // The salesperson the form has always collected and always thrown away.
      // It is its own column now: the job page used to read created_by for
      // this row, which named whoever clicked Save -- a different person from
      // the one who sold the work, and on 298 of 304 jobs nobody at all.
      // Always sent, including as null, so clearing the picker clears the
      // column instead of leaving the old name in place.
      salesperson_id: salespersonId || null,
      job_type: mapJobSubType(),
      priority: priority as Database["public"]["Enums"]["job_priority"],
      scheduled_date: finalDate,
      scheduled_time: finalStartTime,
      // Cents, 0 included. The dollar columns are mirrored from them by
      // jobs_reconcile_money; sending dollars as `total || null` could never
      // save a $0 price.
      estimated_cost_cents: money.estimated_cost_cents,
      actual_cost_cents: money.actual_cost_cents,
      ...(status ? { status } : {}),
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
    // A ZERO-ROW UPDATE IS A SUCCESS IN POSTGRES. An update that RLS refuses —
    // or one whose row has since disappeared — comes back {data: [], error:
    // null}, so checking `error` alone announced "Job updated" for a write that
    // never landed, and the user walked away believing the change was saved.
    // .select() is what turns that silence into a refusal we can report.
    let updateRefused = false;
    // The new job's id, read back from the insert so its activity row names it.
    let newJobId: string | null = null;
    let teamSaveFailed = false;
    let teamSaveError: unknown = null;
    if (isEditMode) {
      const { data: updatedRows, error: updateError } = await supabase
        .from("jobs")
        .update(jobData)
        .eq("id", editId)
        // THE EDIT-SAVE. `sourceBlocked` stops the form rendering for a trashed
        // job, but that is a render-time check against the state at load; the
        // job can be trashed from another screen while this form sits open, and
        // then this statement rewrites a row the operator believes is gone.
        // The refusal copy below already names deletion as a cause, so a
        // filtered-out write reports correctly rather than silently.
        .is("deleted_at", null)
        .select("id");
      error = updateError;
      updateRefused = !updateError && (updatedRows?.length ?? 0) === 0;

      // Then the crew rows, so everyone on screen who is not the lead has one
      // and nobody removed keeps one. Separate statements: a failure here is
      // reported below as a partial save, because the job itself did save.
      if (!updateError && !updateRefused && prefilledTeam) {
        const { insert, remove } = teamRowChanges({
          savedLead: prefilledTeam.lead,
          savedRows: prefilledTeam.rows,
          chips: teamMembers,
          newLead,
        });
        if (remove.length > 0) {
          const { data: removedRows, error: removeError } = await supabase
            .from("job_team_members")
            .delete()
            .eq("job_id", editId)
            .in("agent_id", remove)
            .select("agent_id");
          // A refused DELETE comes back {data: [], error: null}; count it.
          if (removeError || (removedRows?.length ?? 0) !== remove.length) {
            teamSaveFailed = true;
            teamSaveError = removeError;
          }
        }
        if (insert.length > 0) {
          const newRows = insert.map((agentId) => ({ job_id: editId, agent_id: agentId }));
          const { data: insertedRows, error: insertError } = await supabase
            .from("job_team_members")
            .upsert(newRows, { onConflict: "job_id,agent_id" })
            .select("agent_id");
          if (insertError || (insertedRows?.length ?? 0) !== insert.length) {
            teamSaveFailed = true;
            teamSaveError = teamSaveError ?? insertError;
          }
        }
      }
    } else {
      const { data: createdJob, error: insertError } = await supabase
        .from("jobs")
        .insert({
          ...jobData,
          created_by: user?.id,
        })
        .select("id")
        .single();
      error = insertError;
      newJobId = createdJob?.id ?? null;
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

    if (updateRefused) {
      console.error("[job update] update matched no rows", { jobId: editId });
      toast({
        title: "Couldn't update this job",
        description:
          "Nothing was saved — the change didn't reach the job. It may have been deleted, or moved out of your access, since you opened this form. Reload the job and try again.",
        variant: "destructive",
      });
      return;
    }

    toast({ title: isEditMode ? "Job updated" : "Job created" });
    if (teamSaveFailed) {
      toast({
        title: "Job updated, but the team didn't fully save",
        description: reportDbError("job team", teamSaveError, {
          fallback: "Some people weren't added to or removed from the team. Open the job and check its Assignment card.",
        }),
        variant: "destructive",
      });
    }
    logActivity({ action: isEditMode ? "updated" : "created", entityType: "job", entityId: isEditMode ? editId : newJobId ?? undefined, entityLabel: title || "Job" });
    await queryClient.invalidateQueries({ queryKey: ["jobs"] });
    if (isEditMode) {
      // The keys the job page and this form actually read. ["job", id] named
      // nothing, so the job page showed the pre-edit values for five minutes.
      await queryClient.invalidateQueries({ queryKey: ["job-detail", editId] });
      await queryClient.invalidateQueries({ queryKey: ["job-source", editId] });
      await queryClient.invalidateQueries({ queryKey: ["job-team-members", editId] });
    }

    if (!isEditMode && requestId) {
      // Bound and row-checked like every other write here. This one was fully
      // unchecked: a refusal left the request sitting in the open queue with a
      // job already created against it, so the next person converted it a
      // second time. The job itself is safely saved by this point, so this
      // failure must NOT read as "the job wasn't created" — it says the one
      // thing that is actually still undone.
      const { data: convertedRows, error: convertError } = await supabase
        .from("work_orders")
        .update({ status: "converted" as any })
        .eq("id", requestId)
        .select("id");
      if (convertError || (convertedRows?.length ?? 0) === 0) {
        toast({
          title: "Job created, but the request is still open",
          description: reportDbError("work order convert", convertError, {
            fallback: "The request couldn't be marked as converted. Close it by hand so nobody converts it twice.",
          }),
          variant: "destructive",
        });
      }
      invalidateWorkOrderRelated(queryClient, requestId);
    }
    if (isEditMode) {
      navigate(`/jobs/${editId}`);
    } else if (opts.next === "another") {
      // Blank: no ?customer, ?requestId or ?quoteId, so a work order or quote
      // is never linked to a second job by accident. replace keeps Back going
      // to the page the office came from.
      navigate("/jobs/new", { replace: true });
    } else {
      navigate("/jobs");
    }
  };

  /* ── The fence, rendered ──────────────────────────────────────────────────
   * Deliberately NOT a redirect. Bouncing to /jobs looks like the app dropped
   * the click, loses which job was meant, and teaches nobody why. Each of these
   * names the job, gives the reason, and offers the way out.
   *
   * Placed after every hook in this component, so the early returns cannot
   * change the hook order between renders.
   */
  // First, because nothing about the job is read for a role that may not edit
  // it: no spinner waiting on a read that never starts, no trash notice.
  if (editRefused) {
    return (
      <div className="min-h-screen bg-background">
        <div className="w-full max-w-2xl px-4 md:px-8 py-8">
          <div className="rounded-lg border border-border bg-card p-5 flex flex-col sm:flex-row gap-4">
            <Lock className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <p className="text-sm font-bold text-foreground">You can&apos;t edit jobs</p>
                <p className="text-sm text-muted-foreground">
                  Changing a job&apos;s price, schedule, team or status, or moving it to the trash,
                  is for admins and managers. You can still open the job and work on it.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => navigate(`/jobs/${editId}`)} className="h-10">
                  Open the job
                </Button>
                <Button variant="ghost" onClick={() => navigate(-1)} className="h-10">
                  Go back
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Also while a cached source job is being re-read: the form must not show
  // (or prefill from) the old copy.
  if (
    (sourceId && (sourceJobLoading || (!loaded && sourceJobFetching))) ||
    (isEditMode && !loaded && teamRowsQuery.isFetching)
  ) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (sourceId && trashedSource) {
    const jobLabel = sourceJob?.job_number ? `Job #${sourceJob.job_number}` : "This job";
    const deletedOn = (() => {
      const raw = sourceJob?.deleted_at;
      if (!raw) return null;
      const d = new Date(raw);
      return isNaN(d.getTime()) ? null : d.toLocaleDateString();
    })();
    return (
      <div className="min-h-screen bg-background">
        <div className="w-full max-w-2xl px-4 md:px-8 py-8">
          <div className="rounded-lg border-2 border-destructive/60 bg-destructive/10 p-5 flex flex-col sm:flex-row gap-4">
            <Trash2 className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <p className="text-sm font-bold text-destructive">
                  {jobLabel} is in the trash
                </p>
                <p className="text-sm text-muted-foreground">
                  {deletedOn ? `It was deleted ${deletedOn}. ` : ""}
                  {isEditMode
                    ? "A deleted job can't be edited — saving would rewrite the deleted row, so the job would stay in the trash and change at the same time. Restore it first, then make your changes."
                    : "A deleted job can't be copied — the copy would put deleted work back on the schedule with nothing to show where it came from. Restore it first if this work is real, then copy it."}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => navigate(`/jobs/${sourceId}`)} className="h-10">
                  Open {jobLabel} to restore it
                </Button>
                <Button variant="outline" onClick={() => navigate("/jobs/new")} className="h-10">
                  Start a blank job
                </Button>
                <Button variant="ghost" onClick={() => navigate("/jobs")} className="h-10">
                  Back to Jobs
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // A failed read is NOT "the job is fine". We cannot see whether it is in the
  // trash, so we do not edit or copy it — and we say that, rather than showing
  // an empty form that looks like the job simply had nothing in it.
  if (sourceId && sourceJobReadFailed) {
    return (
      <div className="min-h-screen bg-background">
        <div className="w-full max-w-2xl px-4 md:px-8 py-8">
          <div className="rounded-lg border border-border bg-card p-5 flex flex-col sm:flex-row gap-4">
            <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <p className="text-sm font-bold text-foreground">
                  Couldn&apos;t load {isEditMode ? "the job you're editing" : "the job you're copying"}
                </p>
                <p className="text-sm text-muted-foreground">
                  The job couldn&apos;t be read, so there&apos;s no way to tell whether
                  it&apos;s still live or in the trash — and its client, schedule and
                  pricing would be missing from this form. Nothing has been saved. Try
                  again, or start a blank job.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void refetchSourceJob()} className="h-10">
                  Try again
                </Button>
                <Button variant="outline" onClick={() => navigate("/jobs/new")} className="h-10">
                  Start a blank job
                </Button>
                <Button variant="ghost" onClick={() => navigate("/jobs")} className="h-10">
                  Back to Jobs
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Without the crew rows the edit form cannot show the team or save it
  // without dropping someone, so it is not shown. Same shape as the notice
  // above.
  if (isEditMode && teamRowsQuery.isError) {
    return (
      <div className="min-h-screen bg-background">
        <div className="w-full max-w-2xl px-4 md:px-8 py-8">
          <div className="rounded-lg border border-border bg-card p-5 flex flex-col sm:flex-row gap-4">
            <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <p className="text-sm font-bold text-foreground">
                  Couldn&apos;t load the team for the job you&apos;re editing
                </p>
                <p className="text-sm text-muted-foreground">
                  Without it, saving could drop people from the job. Nothing has been saved. Try
                  again, or open the job instead.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void teamRowsQuery.refetch()} className="h-10">
                  Try again
                </Button>
                <Button variant="outline" onClick={() => navigate(`/jobs/${editId}`)} className="h-10">
                  Open the job
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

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
                  {/* Static now that jobs are one-off only. This used to be a
                      button that scrolled to a "Job type" section which the
                      edit layout never rendered anyway. */}
                  <span className="text-sm font-medium">One-off Job</span>
                </div>
                <Separator />
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Salesperson</span>
                  <div>
                    <SalespersonField
                      value={salespersonId}
                      onChange={setSalespersonId}
                      options={salespeople}
                      placeholder="Select"
                      triggerClassName="h-8 w-40 text-xs"
                    />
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

            {/* A start date and a start time only: that is all a job stores.
                The End date and End time inputs here were never saved. */}
            {!scheduleLater && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
                  <div>
                    <Label className="text-xs text-muted-foreground">Start date</Label>
                    <Input type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} />
                  </div>
                </div>

                <div className="mb-4">
                  <Label className="text-xs text-muted-foreground">Start time</Label>
                  <div className="flex gap-3 max-w-xs">
                    <Input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      disabled={anytime}
                      placeholder="Start time"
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
                  {/* It clears the start time; it never added a visit. */}
                  <Checkbox checked={anytime} onCheckedChange={(v) => setAnytime(!!v)} />
                  Anytime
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

          {/* Job forms. The Invoicing card beside it offered a "Remind me to
              invoice" box that was never saved; every complete job with no
              invoice already shows as Requires Invoicing. */}
          <div className="grid grid-cols-1 gap-6 mb-6">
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
                onSaveNewProduct={(name, desc, cost, price) => saveNewProduct.mutate({ name, description: desc, unitCost: cost, unitPrice: price })}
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
            {/* Admin-only, matching the Jobs list's Trash and Restore. */}
            {isAdmin && (
              <Button variant="link" className="text-destructive hover:text-destructive/80 px-0" onClick={handleDelete} disabled={deleting}>
                {deleting ? "Deleting..." : "Delete"}
              </Button>
            )}
            <Button variant="outline" onClick={() => navigate(-1)}>
              Cancel
            </Button>
            <div className="flex ml-auto">
              <Button onClick={() => void handleSave()} disabled={saving} className="gap-1.5">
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
          {/* Convert to Job fills this from the work order's reported problem,
              and the save writes it to the job's description. A value the form
              saves has to be visible where it is saved; the create layout used
              to have no box for it at all. */}
          <Textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="Instructions"
            className="mb-4 min-h-[80px]"
          />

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
              {/* This control used to set teamMembers[0] -- i.e. the ASSIGNED
                  TECH, which the "Assign" picker further down already sets.
                  Picking a salesperson silently reassigned the job, and the
                  salesperson itself was never stored. It writes
                  jobs.salesperson_id now, and assignment stays in "Assign".
                  Same component as the edit layout, so a ?clone= that carried a
                  salesperson forward shows who it will save instead of looking
                  empty. */}
              <div className="flex h-9 items-center">
                <SalespersonField
                  value={salespersonId}
                  onChange={setSalespersonId}
                  options={salespeople}
                  placeholder="Select salesperson"
                  triggerClassName="h-9 w-full"
                />
              </div>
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

        {/* Job type used to offer One-off vs Recurring, and a recurring job's
            Frequency (weekly / bi-weekly / tri-weekly maintenance). Jobs are
            one-off only — recurring work is a service agreement or a route
            visit, both of which schedule themselves and are untouched. */}

        {/* Schedule */}
        <div className="bg-card border border-border rounded-lg p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-foreground">Schedule</h2>
          </div>

          {!scheduleLater && (
            <>
              {/* Not "Total visits 1": saving a job books no visit. */}
              <p className="text-sm text-muted-foreground mb-3">
                On {scheduledDate ? format(new Date(scheduledDate + "T12:00:00"), "MMM d, yyyy") : "—"}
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
                  </>
                )}
              </div>
            </>
          )}

          {/* Assignment does not depend on scheduling, but this control used to
              live INSIDE the branch above — so ticking "Schedule later" left
              the create form with no way to assign anyone, and the
              "Salesperson" select in the header was quietly doing that job
              instead. It no longer is, so the control has to be reachable in
              both states.

              `setTeamMembers([v])` rather than toggleTeamMember: this is a
              single-valued Select and only teamMembers[0] is saved (as
              jobs.assigned_agent_id). Toggling APPENDED, so picking a second
              name left the first one assigned and the screen showing the
              second — a wrong assignment presented as a right one. */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <div>
              <Label className="text-xs text-muted-foreground">Assign</Label>
              <Select value={teamMembers[0] || ""} onValueChange={(v) => setTeamMembers([v])}>
                <SelectTrigger><SelectValue placeholder="Assign" /></SelectTrigger>
                <SelectContent>
                  {agents.map((a) => (
                    <SelectItem key={a.user_id} value={a.user_id}>{a.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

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
              onSaveNewProduct={(name, desc, cost, price) => saveNewProduct.mutate({ name, description: desc, unitCost: cost, unitPrice: price })}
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
                    // The catalog's cost, not the price again: reusing
                    // unit_amount saved every picked line at a 0% margin.
                    unit_cost: item.unit_cost,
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
                      unit_cost: productCost(product),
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
            <Button onClick={() => void handleSave()} disabled={saving} className="rounded-r-none gap-1.5">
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
                <DropdownMenuItem onClick={() => void handleSave({ next: "another" })} className="gap-2 cursor-pointer">
                  <Copy className="h-4 w-4 text-muted-foreground" /> Create Another
                </DropdownMenuItem>
                {/* Both used to run the plain save and send nothing. Shown
                    disabled, with the job page's reasons written out: a phone
                    cannot hover a tooltip. */}
                <DropdownMenuItem disabled className="gap-2 items-start">
                  <Mail className="h-4 w-4 text-muted-foreground mt-0.5" />
                  <span className="flex flex-col">
                    <span>Email Booking Confirmation</span>
                    <span className="text-xs text-muted-foreground">{JOB_ACTION_UNAVAILABLE.email_confirmation}</span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem disabled className="gap-2 items-start">
                  <MessageSquare className="h-4 w-4 text-muted-foreground mt-0.5" />
                  <span className="flex flex-col">
                    <span>Text Booking Confirmation</span>
                    <span className="text-xs text-muted-foreground">{JOB_ACTION_UNAVAILABLE.text_confirmation}</span>
                  </span>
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
  products: { id: string; name: string; description: string | null; type: string; unit_cost: number | null; unit_price?: number | null; unit_cost_cents?: number | null; unit_price_cents?: number | null }[];
  onUpdate: (field: keyof LineItem, value: any) => void;
  onRemove: () => void;
  onSaveNewProduct: (name: string, description: string, unitCost: number, unitPrice: number) => void;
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
                      onUpdate("unit_cost", productCost(p));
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
                      onSaveNewProduct(item.name.trim(), item.description, item.unit_cost, item.unit_price);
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
