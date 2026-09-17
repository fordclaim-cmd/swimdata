import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { resolveLocationNames } from "@/lib/location-embed";
import { useMapKey as __useMapKey } from "@/hooks/useMapKey";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { VISIT_TYPE_LABELS, VISIT_TYPE_OPTIONS } from "@/lib/pool-data";
import { format, addDays, subDays, startOfWeek, isSameDay, addWeeks, subWeeks, differenceInDays } from "date-fns";
import {
  ChevronLeft, ChevronRight, ChevronDown, Plus, Calendar as CalendarIcon, RefreshCw,
  MoreHorizontal, Wrench, Filter, Loader2, MapPin, ClipboardList, Droplets, CalendarDays,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { GoogleMap, useJsApiLoader, Marker } from "@react-google-maps/api";

interface TechProfile {
  user_id: string;
  full_name: string;
}

interface VisitData {
  id: string;
  agent_id: string;
  property_id: string;
  scheduled_date: string;
  scheduled_time: string | null;
  status: string;
  visit_type: string;
  started_at: string | null;
  completed_at: string | null;
  source: "visit" | "job" | "request";
  requestType?: string;
  jobTitle?: string;
  jobPriority?: string;
  locations: {
    id: string;
    name: string;
    address: string;
    lat: number | null;
    lng: number | null;
    customers: { name: string } | null;
  } | null;
}

interface UnscheduledItem {
  id: string;
  visit_type: string;
  property_id: string;
  customer_id: string | null;
  scheduled_date: string | null;
  locations: {
    name: string;
    address: string;
    city: string | null;
    zip: string | null;
    customers: { name: string } | null;
  } | null;
  agent_name?: string;
  source?: "job" | "request";
}

const TECH_COLORS = ["#a3c639", "#991b1b", "#ea580c", "#16a34a", "#2563eb", "#7c3aed", "#db2777", "#0891b2"];

// Sentinel agent for dated work that nobody owns yet. The week reads used to
// require an assignee (`.not("assigned_agent_id","is",null)` on jobs and
// `.not("assigned_to","is",null)` on work orders), so 46 dated jobs and 103
// dated work orders in this tenant never reached the grid -- and the 846 visits
// with a null agent_id came back from the read but matched no tech row, so they
// fell out just the same. That is precisely the work a dispatcher opens this
// screen to find. It is now grouped under its own row instead of dropped.
const UNASSIGNED_AGENT_ID = "__unassigned__";
const UNASSIGNED_COLOR = "#dc2626";

export default function Schedule() {
  const { user, isAdmin, isManager, loading: authLoading } = useAuth();
  // The whole company's week, or only the viewer's own. The dispatcher is the
  // manager seat, and dispatch is what this screen is for: gating it on isAdmin
  // alone gave a dispatcher one row, no crew, no Unassigned row and an Add
  // Visit picker that could assign nobody but themselves. This is the same gate
  // as RouteDashboard, Index and RouteMap, and like them it leaves the office
  // role on the one-person view.
  const canViewAll = isAdmin || isManager;
  const { toast } = useToast();
  const navigate = useNavigate();

  const viewMode = "Week";
  const [currentDate, setCurrentDate] = useState(new Date());
  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [visits, setVisits] = useState<VisitData[]>([]);
  const [unscheduledVisits, setUnscheduledVisits] = useState<UnscheduledItem[]>([]);
  const [unscheduledError, setUnscheduledError] = useState<unknown>(null);
  // Retry handle for the unscheduled bin: the loader lives inside its effect,
  // so a counter in the dependency list is what re-runs it.
  const [unscheduledReload, setUnscheduledReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [showScheduled, setShowScheduled] = useState(true);
  const [sourceFilter, setSourceFilter] = useState<"all" | "visit" | "job" | "request">("all");
  const [showUnscheduled, setShowUnscheduled] = useState(true);
  const [unscheduledFilter, setUnscheduledFilter] = useState<"requests" | "all">("requests");
  const [showMap, setShowMap] = useState(true);
  const [mapKey, setMapKey] = useState<string | null>(null);
  const [expandedCell, setExpandedCell] = useState<string | null>(null); // "techId-dayIdx"
  const [collapsedTechs, setCollapsedTechs] = useState<Set<string>>(new Set());

  // Add dialog
  const [showAdd, setShowAdd] = useState(false);
  const [locations, setLocations] = useState<any[]>([]);
  const [addForm, setAddForm] = useState({ property_id: "", visit_type: "recurring", scheduled_time: "", agent_id: "", scheduled_date: "" });
  // Add Visit used to be a bare button over an async insert: the dialog stayed
  // open for the whole round trip and nothing stopped a second click, so an
  // impatient double-click produced two identical visits.
  //
  // Two variables for one flag, and the split matters. The ref is the latch: it
  // updates synchronously, so a second click landing in the same tick as the
  // first already sees it set. The state only drives the button, and state
  // cannot be the latch -- setAddSaving does not change the value the handler's
  // own closure reads, and `disabled` does not take effect until React commits
  // the re-render, both of which the second click of a real double-click can
  // beat.
  const addInFlight = useRef(false);
  const [addSaving, setAddSaving] = useState(false);

  const weekStart = startOfWeek(currentDate, { weekStartsOn: 0 });
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const dayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // Date range for queries
  const startStr = format(weekDays[0], "yyyy-MM-dd");
  const endStr = format(weekDays[6], "yyyy-MM-dd");

  const mapKeyFromHook = __useMapKey();
  useEffect(() => { if (mapKeyFromHook) setMapKey(mapKeyFromHook); }, [mapKeyFromHook]);

  // Load techs
  useEffect(() => {
    async function loadTechs() {
      if (canViewAll) {
        const { data, error } = await supabase.from("profiles").select("user_id, full_name").order("full_name");
        // `data || []` on a failed read emptied the tech list, and the tech list
        // IS the week grid: every column, the mobile groups, and the Add Visit
        // dialog's default assignee come off it. An admin then sees an empty
        // schedule that looks exactly like a company with no staff on it.
        if (error) {
          console.error("Schedule: tech list load failed", error);
          toast({ title: "Could not load technicians", description: error.message, variant: "destructive" });
          return;
        }
        setTechs(data || []);
      } else if (user) {
        const { data, error } = await supabase.from("profiles").select("user_id, full_name").eq("user_id", user.id).single();
        if (error) {
          console.error("Schedule: own profile load failed", error);
          toast({ title: "Could not load your profile", description: error.message, variant: "destructive" });
          return;
        }
        if (data) setTechs([data]);
      }
    }
    // Not before the role is known: until then every seat reads as one person,
    // and the one-profile list would stand in for the crew.
    if (user && !authLoading) loadTechs();
    // `toast` is the module-scope function from use-toast.ts:137, returned
    // unchanged by every useToast() call, so listing it cannot re-run this.
  }, [user, authLoading, canViewAll, toast]);

  // Load visits + jobs for the week. Any missing recurring visits for the
  // viewed range are generated server-side first.
  const loadVisits = async () => {
    setLoading(true);

    const today = new Date();
    const thirtyDaysOut = addDays(today, 30);

    // Materialise the viewed week (capped at 30 days out, as before) through
    // the database rather than building rows in the browser.
    //
    // The previous client-side loop could never have worked against this
    // schema: it sent visit_type "weekly_maintenance" (not a member of
    // visit_type: recurring | one_off | callback), used
    // onConflict "agent_id,property_id,scheduled_date" for which no unique
    // constraint exists, and never set route_assignment_id -- so anything it
    // did create would have been orphaned from its route and later deleted as
    // stale by rebuild_route_day.
    //
    // materialize_my_route_visits is tenant-scoped, idempotent, and derives the
    // cadence (weekly / biweekly / monthly) from route_assignments.
    const jitDays = weekDays.filter((d) => {
      const diff = differenceInDays(d, today);
      return diff >= 0 && diff <= 30;
    });

    // Two ways of getting this off the critical path have been tried and
    // MEASURED, and both are here as a warning rather than as code. Running
    // the materialiser beside the four reads instead of before them cost more
    // than the ~400ms of waiting it saved (1968ms -> 2263ms, median of five):
    // it is a write, and it contends with the reads it is meant to feed.
    // Trimming the nested customers(name) out of the visits embed below saved
    // 165ms on that one query (1123ms -> 959ms with the names read alongside)
    // and moved this page's wall clock by nothing at all, because the tail is
    // set by whichever of ~30 concurrent requests finishes last.
    if (jitDays.length > 0) {
      const { error: jitErr } = await supabase.rpc("materialize_my_route_visits", {
        _start: format(jitDays[0], "yyyy-MM-dd"),
        _end: format(jitDays[jitDays.length - 1], "yyyy-MM-dd"),
      });
      // Surface failures -- a silently-dropped batch looked like data loss
      // (empty week) with no hint anything went wrong.
      if (jitErr) console.error("Visit generation failed:", jitErr.message);
    }

    // Now fetch the actual data for the week.
    //
    // Every one of these is paged. A week of this board is not a small result:
    // the seeded tenant has 1215 visits in the current 7-day window and the
    // unpaged query returned exactly 1000 of them, so 215 stops were missing
    // from the grid with a success response, no warning, and per-tech counts
    // that simply read low. A dispatcher assigning work off an incomplete
    // board has no way to tell -- which is why this is paged rather than
    // capped with a "showing first N" notice.
    // The grid prints a name, an address and a map pin. Every one of those is a
    // plain column on `properties`, so these read the table and alias the view's
    // names back on rather than paying for its three per-row laterals.
    const GRID_LOCATION =
      "locations:properties(id,name:nickname,address:line1,lat:latitude,lng:longitude,customers(name))";
    const JOB_COLUMNS =
      "id, assigned_agent_id, property_id, scheduled_date, scheduled_time, status, job_type, title, priority, completed_at, " + GRID_LOCATION;

    // Each of the three reads below keeps its own query variable name. They are
    // assignee-filtered on three different columns -- visits.agent_id,
    // jobs.assigned_agent_id, work_orders.assigned_to -- because the tables
    // genuinely disagree, and while all three were called `q` the schema audit
    // resolved every `.eq()` against the last `.from()` in the enclosing scope
    // and reported two of them as errors against `work_orders`.
    const visitsPromise = paginateAll<any>((from, to) => {
      let visitsQ = supabase
        .from("visits")
        .select("id, agent_id, property_id, scheduled_date, scheduled_time, status, visit_type, started_at, completed_at, " + GRID_LOCATION)
        .gte("scheduled_date", startStr)
        .lte("scheduled_date", endStr)
        // scheduled_time is nullable and far from unique, so it cannot carry
        // the paging on its own -- id breaks the ties.
        .order("scheduled_time", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
      if (!canViewAll) visitsQ = visitsQ.eq("agent_id", user!.id);
      return visitsQ;
    });

    const jobsPromise = paginateAll<any>((from, to) => {
      let jobsQ = supabase
        .from("jobs")
        .select(JOB_COLUMNS)
        .gte("scheduled_date", startStr)
        .lte("scheduled_date", endStr)
        // A trashed job is not scheduled work. `jobs` is soft-deleted -- the row
        // stays and only `deleted_at` is set -- so without this filter deleting a
        // job left it sitting on the calendar for the whole office to work from.
        // This grid never shows trash, so the filter is unconditional here.
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to);
      if (!canViewAll) jobsQ = jobsQ.eq("assigned_agent_id", user!.id);
      return jobsQ;
    });

    const requestsPromise = paginateAll<any>((from, to) => {
      let workOrdersQ = supabase
        .from("work_orders")
        .select("id, assigned_to, title, work_order_type, scheduled_date, scheduled_time, status, " + GRID_LOCATION)
        .gte("scheduled_date", startStr)
        .lte("scheduled_date", endStr)
        .not("status", "in", "(closed,cancelled)")
        .order("id", { ascending: true })
        .range(from, to);
      if (!canViewAll) workOrdersQ = workOrdersQ.eq("assigned_to", user!.id);
      return workOrdersQ;
    });

    // Also pick up jobs where the current user is on the team (multi-tech assignments)
    const teamJobsPromise = (async (): Promise<any[]> => {
      if (canViewAll) return [];
      // `tm || []` on a failed read produced an empty id list, and the early
      // return below then reported "no team jobs" -- so a tech assigned to a
      // multi-tech job saw a week with that job simply missing, with nothing
      // anywhere saying the lookup had failed.
      //
      // Deliberately NOT thrown: the Promise.all below catches and substitutes
      // `[[], [], [], []]`, so throwing here would blank the ENTIRE week --
      // visits, jobs and work orders included -- over one secondary lookup.
      // Surface it and degrade only this slice.
      const { data: tm, error: tmErr } = await supabase
        .from("job_team_members")
        .select("job_id")
        .eq("agent_id", user!.id);
      if (tmErr) {
        console.error("Schedule: team job membership lookup failed", tmErr);
        toast({
          title: "Some jobs may be missing",
          description: "Could not load the jobs you are on as a team member.",
          variant: "destructive",
        });
        return [];
      }
      const ids = (tm || []).map((r: any) => r.job_id);
      if (ids.length === 0) return [];
      return await paginateAll<any>((from, to) =>
        supabase
          .from("jobs")
          .select(JOB_COLUMNS)
          .in("id", ids)
          .gte("scheduled_date", startStr)
          .lte("scheduled_date", endStr)
          // Same fence as the primary read above: job_team_members rows outlive
          // the soft-delete, so a trashed multi-tech job would otherwise come
          // back through this second path after the first one dropped it.
          .is("deleted_at", null)
          .order("id", { ascending: true })
          .range(from, to)
      );
    })();

    const [visitRows, jobRows, teamJobRows, requestRows] = await Promise.all([
      visitsPromise, jobsPromise, teamJobsPromise, requestsPromise,
    ]).catch((err) => {
      // Same class as everything else fixed on this pass: this substitutes four
      // empty arrays, and an empty week is what a genuinely free week looks
      // like. The log alone is not enough -- nobody has the console open.
      console.error("Schedule load failed", err);
      toast({
        title: "Schedule could not be loaded",
        description: "This week is showing as empty because the query failed, not because it is free.",
        variant: "destructive",
      });
      return [[], [], [], []] as any[][];
    });

    // `properties.nickname` is blank for most pools; the view folded in the street
    // line and the grid still expects that single `name`.
    [visitRows, jobRows, teamJobRows, requestRows].forEach((rows) => resolveLocationNames(rows as any[]));

    // Merge primary + team jobs, dedup by id, and ensure team jobs show on the current user's row
    const mergedJobsMap = new Map<string, any>();
    (jobRows as any[]).forEach((j) => mergedJobsMap.set(j.id, j));
    (teamJobRows as any[]).forEach((j) => {
      const existing = mergedJobsMap.get(j.id);
      // For anyone without the company view, surface as their own row so it
      // appears under their tech
      const row = !canViewAll ? { ...j, assigned_agent_id: user!.id } : j;
      if (!existing) mergedJobsMap.set(j.id, row);
    });
    const mergedJobs = Array.from(mergedJobsMap.values());

    // A null assignee is folded onto the sentinel agent so the row below can
    // group it. Reads for anyone without the company view are
    // `.eq(<assignee>, user.id)`, so nulls never reach here for a technician --
    // the Unassigned row is a dispatcher view.
    const visitItems: VisitData[] = (visitRows as any[]).map((v) => ({
      ...v,
      agent_id: v.agent_id || UNASSIGNED_AGENT_ID,
      source: "visit" as const,
    }));

    const jobItems: VisitData[] = mergedJobs.map((j) => ({
      id: j.id,
      agent_id: j.assigned_agent_id || UNASSIGNED_AGENT_ID,
      property_id: j.property_id,
      scheduled_date: j.scheduled_date,
      scheduled_time: j.scheduled_time,
      status: j.status,
      visit_type: j.job_type,
      started_at: null,
      completed_at: j.completed_at,
      source: "job" as const,
      jobTitle: j.title,
      jobPriority: j.priority,
      locations: j.locations,
    }));

    const requestItems: VisitData[] = (requestRows as any[]).map((r) => ({
      id: r.id,
      agent_id: r.assigned_to || UNASSIGNED_AGENT_ID,
      property_id: r.locations?.id || "",
      scheduled_date: r.scheduled_date,
      scheduled_time: r.scheduled_time || null,
      status: r.status,
      visit_type: "request",
      started_at: null,
      completed_at: null,
      source: "request" as const,
      jobTitle: r.title,
      requestType: r.work_order_type,
      locations: r.locations,
    }));

    setVisits([...visitItems, ...jobItems, ...requestItems]);
    setLoading(false);
  };

  // Waits for the role. Until it is known every seat looks like a technician,
  // so the first load ran the one-person reads, and nothing stops that slower
  // scoped result from landing after the company-wide one and replacing it.
  useEffect(() => { if (user && !authLoading) loadVisits(); }, [user, authLoading, startStr, endStr, canViewAll]);

  // Load unscheduled (visits with no agent or status issues)
  // Only re-run when the date range changes, not on every visits state change
  useEffect(() => {
    async function loadUnscheduled() {
      // For now, show jobs that are pending/unassigned
      const BIN_LOCATION =
        "locations:properties(name:nickname,address:line1,city,zip:postal_code,customers(name))";
      const [{ data: jobData, error: jobErr }, { data: reqData, error: reqErr }] = await Promise.all([
        supabase
          .from("jobs")
          .select("id, job_type, property_id, customer_id, scheduled_date, " + BIN_LOCATION)
          .in("status", ["unscheduled", "scheduled"])
          // The bin is a to-do list -- it is where a dispatcher goes looking for
          // work nobody has put on the board yet. A trashed job in it is work
          // someone will pick up and schedule.
          .is("deleted_at", null)
          // "Unscheduled" means no date, the same test as the Jobs list's
          // Unscheduled filter. On status alone the bin also listed every dated
          // job already sitting on the grid above, which invites booking it
          // twice, and pushed the real undated jobs past the ten rows shown.
          .is("scheduled_date", null)
          // Every row is undated now, so the oldest waiting comes first, as the
          // work-order read below already does.
          .order("created_at"),
        supabase
          .from("work_orders")
          .select("id, work_order_type, property_id, customer_id, scheduled_date, " + BIN_LOCATION)
          .is("assigned_to", null)
          // A converted work order has already become a quote or a job, and
          // that is the work now. The week grid keeps it on purpose, because
          // the route boards show it as completed; this to-do list does not.
          .not("status", "in", "(closed,cancelled,converted)")
          .order("created_at"),
      ]);
      // Promise.all resolves a failed read as { data: null, error }. Unbound,
      // both errors collapsed into `jobData || []` and the bin rendered "No
      // unscheduled items" -- the one sentence that means "everything is
      // scheduled". Work that nobody has put on the board is precisely the work
      // that gets forgotten, so say the read failed and keep whatever the bin
      // already held rather than replacing it with an empty one.
      if (jobErr || reqErr) {
        console.error("Unscheduled bin load failed", jobErr || reqErr);
        setUnscheduledError(jobErr || reqErr);
        return;
      }
      setUnscheduledError(null);
      resolveLocationNames(jobData || []);
      resolveLocationNames(reqData || []);

      const jobItems: UnscheduledItem[] = (jobData || []).map((j: any) => ({
        id: j.id,
        visit_type: j.job_type,
        property_id: j.property_id,
        customer_id: j.customer_id,
        scheduled_date: j.scheduled_date,
        locations: j.locations,
        source: "job",
      }));
      const requestItems: UnscheduledItem[] = (reqData || []).map((r: any) => ({
        id: r.id,
        visit_type: r.work_order_type || "request",
        property_id: r.property_id,
        customer_id: r.customer_id,
        scheduled_date: r.scheduled_date,
        locations: r.locations,
        source: "request",
      }));
      setUnscheduledVisits([...requestItems, ...jobItems]);
    }
    loadUnscheduled();
  }, [startStr, endStr, unscheduledReload]);

  // Get visits for a specific tech + day
  const getVisitsForTechDay = (techId: string, date: Date) => {
    const dateStr = format(date, "yyyy-MM-dd");
    return visits.filter((v) => v.agent_id === techId && v.scheduled_date === dateStr && (sourceFilter === "all" || v.source === sourceFilter));
  };

  // Calculate stats for a tech on a day
  const getTechDayStats = (techId: string, date: Date) => {
    const dayVisits = getVisitsForTechDay(techId, date);
    const total = dayVisits.length;
    const completed = dayVisits.filter((v) => v.status === "completed").length;
    const visitCount = dayVisits.filter((v) => v.source === "visit").length;
    const jobCount = dayVisits.filter((v) => v.source === "job").length;
    const requestCount = dayVisits.filter((v) => v.source === "request").length;
    
    // Estimate miles (placeholder)
    const locatedVisits = dayVisits.filter((v) => v.locations?.lat && v.locations?.lng);
    const estimatedMiles = Math.round(locatedVisits.length * 2.5);
    
    // Time range
    const times = dayVisits
      .filter((v) => v.scheduled_time)
      .map((v) => v.scheduled_time!)
      .sort();
    const startTime = times[0] ? formatTimeShort(times[0]) : "";
    const endTime = times[times.length - 1] ? formatTimeShort(times[times.length - 1]) : "";

    // Job types breakdown
    const jobsByType = dayVisits
      .filter((v) => v.source === "job")
      .reduce((acc, j) => {
        const label = VISIT_TYPE_LABELS[j.visit_type] || j.visit_type;
        acc[label] = (acc[label] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

    return { total, completed, visitCount, jobCount, requestCount, estimatedMiles, startTime, endTime, jobsByType };
  };

  const formatTimeShort = (time: string) => {
    const [h, m] = time.split(":");
    const hour = parseInt(h);
    const ampm = hour >= 12 ? "pm" : "am";
    const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
    return `${h12}:${m} ${ampm}`;
  };

  // Navigation
  const goToday = () => setCurrentDate(new Date());
  const goPrev = () => setCurrentDate((d) => subWeeks(d, 1));
  const goNext = () => setCurrentDate((d) => addWeeks(d, 1));

  // Add visit
  const openAdd = async () => {
    // 1420 active pools, so this picker was quietly 420 pools short of the
    // book: the ones sorting after the 1000th name could not be scheduled from
    // this dialog at all. Paged, and narrowed to the columns the option row
    // actually prints -- `*, customers(*)` was pulling every column of both
    // tables to render "name (customer) — address".
    //
    // Reads `properties` rather than the `locations` view: three of the columns
    // the option row prints are plain, and the view's laterals were 13,037 of
    // this read's 13,167 shared buffers (26.7ms -> 7.0ms).
    //
    // Paging orders by nickname, which is null for most pools, so the option
    // list is alphabetized here instead. The set is the same either way; the
    // ordering now comes from the browser's collation rather than the
    // database's, which can reorder names that differ only in punctuation.
    const data = await paginateAll<any>((from, to) =>
      supabase
        .from("properties")
        .select("id, name:nickname, address:line1, customers(name)")
        .eq("active", true)
        .order("nickname", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ).catch((err) => {
      console.error("Location list failed to load", err);
      return [] as any[];
    });
    // `name` is the raw nickname here, blank on most pools; the view folded in
    // the street line, and the option row prints that same single name.
    for (const loc of data) if (!loc.name) loc.name = loc.address ?? null;
    data.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")) || String(a.id).localeCompare(String(b.id)));
    setLocations(data);
    setAddForm({ property_id: "", visit_type: "recurring", scheduled_time: "", agent_id: techs[0]?.user_id || "", scheduled_date: format(new Date(), "yyyy-MM-dd") });
    setShowAdd(true);
  };

  const handleAdd = async () => {
    if (addInFlight.current) return;
    if (!addForm.property_id || !addForm.agent_id) {
      toast({ title: "Select location and tech", variant: "destructive" });
      return;
    }
    addInFlight.current = true;
    setAddSaving(true);
    try {
      // There used to be a SELECT here that looked for an existing visit and
      // bailed if it found one. A read can never prevent a write it does not
      // participate in -- two clicks both read "nothing there" and both
      // inserted -- and it asked the wrong question anyway: it filtered on
      // agent_id, so booking the same pool twice on one day under two different
      // techs sailed straight past it. The database decides now:
      // visits_one_live_per_property_date allows exactly one live visit per
      // pool per day, and we translate its rejection into English below.
      const { error } = await supabase.from("visits").insert({
        property_id: addForm.property_id,
        agent_id: addForm.agent_id,
        scheduled_date: addForm.scheduled_date,
        visit_type: addForm.visit_type as any,
        scheduled_time: addForm.scheduled_time || null,
        status: "scheduled" as const,
      });
      if (error) {
        if (error.code === "23505") {
          // Losing the race is the expected outcome of a double-click, not a
          // failure worth showing raw Postgres text for. Leave the dialog open
          // so the date or the pool can be corrected without starting over.
          toast({
            title: "Already scheduled",
            description: "This pool already has a visit on that date. Pick another date, or open the existing visit to change its tech or time.",
            variant: "destructive",
          });
          return;
        }
        toast({ title: "Error", description: error.message, variant: "destructive" });
        return;
      }
      toast({ title: "Visit added" });
      setShowAdd(false);
      loadVisits();
    } finally {
      addInFlight.current = false;
      setAddSaving(false);
    }
  };

  // Map locations
  const allLocations = useMemo(() => {
    const locs: { lat: number; lng: number }[] = [];
    visits.forEach((v) => {
      if (v.locations?.lat && v.locations?.lng) locs.push({ lat: v.locations.lat, lng: v.locations.lng });
    });
    return locs;
  }, [visits]);

  const mapCenter = useMemo(() => {
    if (!allLocations.length) return { lat: 26.1224, lng: -80.1373 };
    return {
      lat: allLocations.reduce((s, l) => s + l.lat, 0) / allLocations.length,
      lng: allLocations.reduce((s, l) => s + l.lng, 0) / allLocations.length,
    };
  }, [allLocations]);

  // Mobile helpers
  const toggleTechCollapse = (techId: string) => {
    setCollapsedTechs((prev) => {
      const next = new Set(prev);
      if (next.has(techId)) next.delete(techId); else next.add(techId);
      return next;
    });
  };

  const sourceDotClass = (source: string) =>
    source === "visit" ? "bg-emerald-500" : source === "job" ? "bg-amber-500" : "bg-blue-500";

  const sourceLabel = (source: string) =>
    source === "visit" ? "Visit" : source === "job" ? "Job" : "Request";

  const statusBadgeClass = (status: string) =>
    status === "completed"
      ? "bg-emerald-500/10 text-emerald-700 border-emerald-200"
      : status === "in_progress"
      ? "bg-amber-500/10 text-amber-700 border-amber-200"
      : "bg-muted text-muted-foreground border-border";

  const navigateToItem = (v: VisitData) => {
    if (v.source === "visit") navigate(`/visit/${v.id}`);
    else if (v.source === "request") navigate(`/requests/${v.id}`);
    else navigate(`/jobs/${v.id}`);
  };

  // For mobile: visits for current day
  const mobileDayVisits = visits.filter(
    (v) => v.scheduled_date === format(currentDate, "yyyy-MM-dd") &&
    (sourceFilter === "all" || v.source === sourceFilter)
  );

  // Rows for the week grid. The Unassigned row is appended only when the loaded
  // week actually holds unowned work, so an absent row means "nothing is
  // unassigned" rather than an always-on empty lane. It is never offered to
  // anyone without the company view: their reads are assignee-scoped, so the
  // row would always be empty for them.
  const hasUnassignedWork = useMemo(
    () => visits.some((v) => v.agent_id === UNASSIGNED_AGENT_ID),
    [visits],
  );
  const gridTechs = useMemo<TechProfile[]>(
    () =>
      canViewAll && hasUnassignedWork
        ? [...techs, { user_id: UNASSIGNED_AGENT_ID, full_name: "Unassigned" }]
        : techs,
    [techs, canViewAll, hasUnassignedWork],
  );

  // Group by tech for admin day/timeline view
  const mobileTechGroups = gridTechs.map((tech) => ({
    tech,
    items: mobileDayVisits.filter((v) => v.agent_id === tech.user_id),
  })).filter((g) => g.items.length > 0 || canViewAll);

  return (
    <>
    {/* ═══════════════════════════════════════════════════════
        MOBILE VIEW  (hidden on md+)
    ════════════════════════════════════════════════════════ */}
    <div className="md:hidden flex flex-col min-h-screen bg-background">
      {/* Sticky Header */}
      <div className="sticky top-0 z-30 bg-background border-b border-border px-4 pt-3 pb-2 space-y-2">
        {/* Row 1: Date pill + nav */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 bg-primary/10 text-primary rounded-full px-3 py-1.5 flex-1 min-w-0">
              <CalendarDays className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />
              <span className="text-xs font-semibold truncate">
                {`Week of ${format(weekDays[0], "MMM d")} – ${format(weekDays[6], "MMM d, yyyy")}`}
              </span>
            </div>
          <button onClick={goPrev} className="p-2.5 rounded-xl hover:bg-muted text-muted-foreground min-w-[44px] min-h-[44px] flex items-center justify-center">
            <ChevronLeft className="h-4 w-4" strokeWidth={2.5} />
          </button>
          <button onClick={goToday} className="px-2.5 py-2 rounded-xl border border-border text-xs font-semibold text-foreground min-h-[44px] hover:bg-muted">
            Today
          </button>
          <button onClick={goNext} className="p-2.5 rounded-xl hover:bg-muted text-muted-foreground min-w-[44px] min-h-[44px] flex items-center justify-center">
            <ChevronRight className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>

        {/* Row 2: View toggle + filter chip */}
        <div className="flex items-center gap-2">
          {/* Source filter chip */}
          <div className="flex items-center gap-1.5 flex-1 overflow-x-auto no-scrollbar">
            {(["all", "visit", "job", "request"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setSourceFilter(f)}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold border shrink-0 transition-colors min-h-[36px] ${
                  sourceFilter === f
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background text-muted-foreground border-border hover:bg-muted"
                }`}
              >
                {f !== "all" && <span className={`h-2 w-2 rounded-full ${sourceDotClass(f)}`} />}
                {f === "all" ? "All" : f === "visit" ? "Cleans" : f === "job" ? "Jobs" : "Requests"}
              </button>
            ))}
          </div>

          {/* Refresh */}
          <button onClick={loadVisits} className="p-2.5 rounded-xl hover:bg-muted text-muted-foreground min-w-[44px] min-h-[44px] flex items-center justify-center">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} strokeWidth={2.5} />
          </button>
        </div>
      </div>

      {/* ── ADMIN WEEK MODE: horizontal day chips ── */}
      {canViewAll && viewMode === "Week" && (
        <div className="flex gap-2 px-4 py-3 overflow-x-auto no-scrollbar">
          {weekDays.map((day, i) => {
            const isSelected = isSameDay(day, currentDate);
            const isToday = isSameDay(day, new Date());
            const dayCount = visits.filter(
              (v) => v.scheduled_date === format(day, "yyyy-MM-dd") &&
              (sourceFilter === "all" || v.source === sourceFilter)
            ).length;
            return (
              <button
                key={i}
                onClick={() => setCurrentDate(day)}
                className={`flex flex-col items-center gap-0.5 px-3 py-2 rounded-2xl shrink-0 min-w-[52px] min-h-[64px] justify-center transition-colors ${
                  isSelected
                    ? "bg-primary text-primary-foreground"
                    : isToday
                    ? "bg-primary/10 text-primary border border-primary/30"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                <span className="text-[10px] font-semibold uppercase tracking-wide">{dayLabels[i]}</span>
                <span className="text-lg font-bold leading-none">{format(day, "d")}</span>
                {dayCount > 0 && (
                  <span className={`text-[10px] font-medium ${isSelected ? "text-primary-foreground/80" : "text-primary"}`}>
                    {dayCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* ── TIMELINE BODY ── */}
      <div className="flex-1 px-4 pb-28 space-y-2 pt-2">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="text-sm text-muted-foreground">Loading schedule…</span>
          </div>
        ) : mobileDayVisits.length === 0 ? (
          /* Empty state */
          <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
            <div className="h-16 w-16 rounded-2xl bg-muted flex items-center justify-center">
              <CalendarDays className="h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
            </div>
            <div>
              <p className="font-semibold text-foreground">No stops scheduled</p>
              <p className="text-sm text-muted-foreground mt-1">
                No stops for this day. Tap another day chip above.
              </p>
            </div>
            {canViewAll && (
              <button
                onClick={openAdd}
                className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-yellow-500 text-white font-semibold text-sm min-h-[44px]"
              >
                <Plus className="h-4 w-4" strokeWidth={2.5} /> Add Visit
              </button>
            )}
          </div>
        ) : canViewAll ? (
          /* Admin: grouped by tech with collapsible sections */
          mobileTechGroups.map(({ tech, items }, techIdx) => {
            if (items.length === 0) return null;
            const isCollapsed = collapsedTechs.has(tech.user_id);
            const completed = items.filter((v) => v.status === "completed").length;
            const isUnassignedGroup = tech.user_id === UNASSIGNED_AGENT_ID;
            const groupColor = isUnassignedGroup ? UNASSIGNED_COLOR : TECH_COLORS[techIdx % TECH_COLORS.length];
            return (
              <div key={tech.user_id} className="rounded-2xl border border-border bg-card overflow-hidden">
                {/* Tech section header */}
                <button
                  className="w-full flex items-center gap-3 px-4 py-3 min-h-[52px] hover:bg-muted/40 transition-colors"
                  onClick={() => toggleTechCollapse(tech.user_id)}
                >
                  <span
                    className="h-3 w-3 rounded-full shrink-0"
                    style={{ backgroundColor: groupColor }}
                  />
                  <span
                    className="text-sm font-bold flex-1 text-left truncate"
                    style={{ color: groupColor }}
                  >
                    {tech.full_name}
                  </span>
                  <span className="text-xs text-muted-foreground font-medium">
                    {isUnassignedGroup ? `${items.length} to assign` : `${completed}/${items.length}`}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 text-muted-foreground transition-transform ${isCollapsed ? "" : "rotate-180"}`}
                    strokeWidth={2.5}
                  />
                </button>

                {/* Stop cards */}
                {!isCollapsed && (
                  <div className="divide-y divide-border border-t border-border">
                    {items.map((v) => {
                      const customerName = v.source === "job" && v.jobTitle
                        ? v.jobTitle
                        : v.source === "request"
                        ? (v.requestType || v.jobTitle || "Request")
                        : (v.locations?.customers?.name || v.locations?.name || "Unknown");
                      return (
                        <button
                          key={v.id}
                          className="w-full flex items-start gap-3 px-4 py-3 min-h-[64px] hover:bg-muted/30 transition-colors text-left"
                          onClick={() => navigateToItem(v)}
                        >
                          <span className={`mt-1.5 h-2.5 w-2.5 rounded-full shrink-0 ${sourceDotClass(v.source)}`} />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-bold text-foreground truncate">{customerName}</p>
                            {v.locations?.address && (
                              <p className="text-xs text-muted-foreground truncate mt-0.5">
                                <MapPin className="inline h-3 w-3 mr-0.5" strokeWidth={2.5} />
                                {v.locations.address}
                              </p>
                            )}
                            <p className="text-[10px] text-muted-foreground mt-0.5">{sourceLabel(v.source)}</p>
                          </div>
                          <div className="flex flex-col items-end gap-1.5 shrink-0">
                            {v.scheduled_time && (
                              <span className="text-xs font-medium text-foreground bg-muted px-2 py-0.5 rounded-full">
                                {formatTimeShort(v.scheduled_time)}
                              </span>
                            )}
                            <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${statusBadgeClass(v.status)}`}>
                              {v.status}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          /* Agent (non-admin): flat timeline for their own stops */
          <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
            {mobileDayVisits.map((v) => {
              const customerName = v.source === "job" && v.jobTitle
                ? v.jobTitle
                : v.source === "request"
                ? (v.requestType || v.jobTitle || "Request")
                : (v.locations?.customers?.name || v.locations?.name || "Unknown");
              return (
                <button
                  key={v.id}
                  className="w-full flex items-start gap-3 px-4 py-3.5 min-h-[64px] hover:bg-muted/30 transition-colors text-left"
                  onClick={() => navigateToItem(v)}
                >
                  <span className={`mt-1.5 h-2.5 w-2.5 rounded-full shrink-0 ${sourceDotClass(v.source)}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-foreground truncate">{customerName}</p>
                    {v.locations?.address && (
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        <MapPin className="inline h-3 w-3 mr-0.5" strokeWidth={2.5} />
                        {v.locations.address}
                      </p>
                    )}
                    <p className="text-[10px] text-muted-foreground mt-0.5">{sourceLabel(v.source)}</p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5 shrink-0">
                    {v.scheduled_time && (
                      <span className="text-xs font-medium text-foreground bg-muted px-2 py-0.5 rounded-full">
                        {formatTimeShort(v.scheduled_time)}
                      </span>
                    )}
                    <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${statusBadgeClass(v.status)}`}>
                      {v.status}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Action Button — dispatch view only */}
      {canViewAll && (
        <button
          onClick={openAdd}
          // Desktop only. This FAB is the desktop layout's add control; the
          // md:hidden mobile layout above has its own "Add Visit" button. It was
          // rendering on mobile too, where bottom-6 put it inside the tab bar's
          // 4.25rem and the nav painted over it — invisible and untappable, but
          // harmless because the mobile button exists. Hidden explicitly so it
          // stops being a phantom control that a future layout change could
          // surface on top of the real one.
          className="hidden md:flex fixed bottom-6 right-5 z-40 h-14 w-14 rounded-2xl bg-yellow-500 shadow-lg items-center justify-center hover:bg-yellow-400 active:scale-95 transition-all"
          aria-label="Add Visit"
        >
          <Plus className="h-6 w-6 text-white" strokeWidth={2.5} />
        </button>
      )}
    </div>

    {/* ═══════════════════════════════════════════════════════
        DESKTOP VIEW  (hidden below md)
    ════════════════════════════════════════════════════════ */}
    <div className="hidden md:flex md:flex-col p-4 w-full h-full">
      {/* Header Banner */}
      {/* Same shape as the Lead Pipeline header: white card, ink title and a
          muted subtitle on the left, the one primary action on the right, and
          the controls in a second row underneath. */}
      <div className="rounded-2xl glass-panel overflow-hidden mb-4">
        <div className="bg-card border-b border-border px-4 py-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-bold text-heading tracking-normal truncate">Schedule</h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              {`Week of ${format(weekDays[0], "MMM d, yyyy")}`}
            </p>
          </div>
          <Button onClick={openAdd} className="gap-2 shrink-0 font-semibold">
            <Plus className="h-4 w-4" /> Add visit
          </Button>
        </div>

        {/* Controls */}
        <div className="px-4 py-3 flex items-center justify-between flex-wrap gap-3 bg-card">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1">
              <button title="Previous" onClick={goPrev} className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button title="Next" onClick={goNext} className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <Button size="sm" variant="outline" onClick={goToday}>Today</Button>
            <Button size="sm" variant="outline" onClick={loadVisits}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            <Select value={sourceFilter} onValueChange={(v) => setSourceFilter(v as any)}>
              <SelectTrigger className="w-[150px] h-9">
                <Filter className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="visit">
                  <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Pool Cleaning</span>
                </SelectItem>
                <SelectItem value="request">
                  <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-blue-500" /> Requests</span>
                </SelectItem>
                <SelectItem value="job">
                  <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-amber-500" /> Jobs</span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* The three layers as a segmented control, the way the pipeline
              page toggles Pipeline / List. Each is independent: any mix of
              the three can be on. */}
          <div className="flex items-center gap-1 rounded-lg bg-muted p-1 shrink-0">
            {[
              { label: "Scheduled", on: showScheduled, set: setShowScheduled },
              { label: "Unscheduled", on: showUnscheduled, set: setShowUnscheduled },
              { label: "Map", on: showMap, set: setShowMap },
            ].map((layer) => (
              <button
                key={layer.label}
                type="button"
                aria-pressed={layer.on}
                onClick={() => layer.set(!layer.on)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  layer.on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {layer.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className={`flex-1 min-h-0 grid gap-4 ${showMap ? "grid-cols-1 xl:grid-cols-[1fr_400px]" : "grid-cols-1"}`}>
        {/* Schedule Grid */}
        <div className="overflow-x-auto min-h-0 flex flex-col">
          {showScheduled && (
            <div className="flex flex-col min-h-0 flex-1">
              {/* Filter row */}
              <div className="flex items-center gap-2 mb-2">
                <Filter className="h-4 w-4 text-muted-foreground" />
                <span className="text-xs font-medium text-muted-foreground">Filter Scheduled</span>
              </div>

              {viewMode === "Week" && (
              /* Week Grid */
              <div className="border border-border rounded-xl bg-card overflow-hidden flex flex-col h-full">
                {/* Day Headers */}
                <div className="grid shrink-0" style={{ gridTemplateColumns: "160px repeat(7, 1fr)" }}>
                  <div className="bg-muted px-3 py-2 border-b border-r border-border" />
                  {weekDays.map((day, i) => {
                    const isToday = isSameDay(day, new Date());
                    return (
                      <div
                        key={i}
                        className={`px-2 py-2 border-b border-r border-border text-center last:border-r-0 transition-colors ${isToday ? "" : "bg-muted/50"}`}
                      >
                        <div className="text-xs font-medium text-muted-foreground">{dayLabels[i]}</div>
                        <div className={`text-lg font-bold mt-0.5 ${
                          isToday
                            ? "bg-primary text-primary-foreground rounded-full w-8 h-8 flex items-center justify-center mx-auto"
                            : "text-foreground"
                        }`}>
                          {format(day, "d")}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Tech Rows */}
                <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
                {loading ? (
                  <div className="flex justify-center py-12 flex-1">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  gridTechs.map((tech, techIdx) => {
                    const isUnassignedRow = tech.user_id === UNASSIGNED_AGENT_ID;
                    const rowColor = isUnassignedRow ? UNASSIGNED_COLOR : TECH_COLORS[techIdx % TECH_COLORS.length];
                    return (
                    <div key={tech.user_id} className={`grid flex-1 min-h-[90px] ${isUnassignedRow ? "bg-destructive/5" : ""}`} style={{ gridTemplateColumns: "160px repeat(7, 1fr)" }}>
                      {/* Tech Name */}
                      <div className="px-3 py-3 border-b border-r border-border flex items-center gap-1.5 h-full">
                        {isUnassignedRow && <AlertTriangle className="h-3.5 w-3.5 shrink-0" style={{ color: rowColor }} />}
                        <span className="text-sm font-semibold" style={{ color: rowColor }}>
                          {tech.full_name}
                        </span>
                      </div>

                      {/* Day Cells */}
                      {weekDays.map((day, dayIdx) => {
                        const stats = getTechDayStats(tech.user_id, day);
                        const hasVisits = stats.total > 0;
                        const progressPct = stats.total > 0 ? (stats.completed / stats.total) * 100 : 0;
                        const cellKey = `${tech.user_id}-${dayIdx}`;
                        const isExpanded = expandedCell === cellKey;
                        const dayVisits = getVisitsForTechDay(tech.user_id, day);

                        return (
                          <div
                            key={dayIdx}
                            className={`px-2 py-2 border-b border-r border-border last:border-r-0 h-full relative group ${hasVisits ? "cursor-pointer" : ""}`}
                            onClick={() => {
                              if (!hasVisits) return;
                              // The Unassigned row has no tech to route, so the
                              // cell opens its item list in place instead of
                              // navigating to /route/__unassigned__.
                              if (isUnassignedRow) setExpandedCell(isExpanded ? null : cellKey);
                              else navigate(`/route/${tech.user_id}/${format(day, "yyyy-MM-dd")}`);
                            }}
                          >
                            {/* More menu — toggles the per-stop expansion block */}
                            <button
                              className="absolute top-1 right-1 p-0.5 rounded hover:bg-muted text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity"
                              onClick={(e) => { e.stopPropagation(); setExpandedCell(isExpanded ? null : cellKey); }}
                              aria-label={isExpanded ? "Collapse day details" : "Expand day details"}
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>

                            {hasVisits ? (
                              <div className="flex flex-col justify-between h-full gap-1">
                                <div className="flex items-center gap-1.5">
                                  <div className="h-3 w-3 rounded-sm shrink-0" style={{ backgroundColor: rowColor }} />
                                  <span className="text-sm font-bold text-foreground">{isUnassignedRow ? `${stats.total} unassigned` : `${stats.completed} / ${stats.total}`}</span>
                                </div>

                                <div className="flex flex-wrap gap-1">
                                  {stats.visitCount > 0 && (
                                    <span className="text-[10px] bg-emerald-500/10 text-emerald-700 px-1.5 py-0.5 rounded-full font-medium">
                                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 mr-0.5 align-middle" />
                                      {stats.visitCount} clean{stats.visitCount > 1 ? "s" : ""}
                                    </span>
                                  )}
                                  {stats.requestCount > 0 && (
                                    <span className="text-[10px] bg-blue-500/10 text-blue-700 px-1.5 py-0.5 rounded-full font-medium">
                                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-blue-500 mr-0.5 align-middle" />
                                      {stats.requestCount} req{stats.requestCount > 1 ? "s" : ""}
                                    </span>
                                  )}
                                  {Object.entries(stats.jobsByType).map(([type, count]) => (
                                    <span key={type} className="text-[10px] bg-amber-500/10 text-amber-700 px-1.5 py-0.5 rounded-full font-medium">
                                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500 mr-0.5 align-middle" />
                                      {count} {type}
                                    </span>
                                  ))}
                                </div>

                                <div className="flex justify-between text-[10px] text-muted-foreground">
                                  <span>{stats.estimatedMiles}mi</span>
                                  <span>0mi</span>
                                </div>

                                <div className="h-1.5 w-full bg-muted rounded-full overflow-hidden">
                                  <div className="h-full rounded-full transition-all" style={{ width: `${progressPct}%`, backgroundColor: rowColor }} />
                                </div>

                                {(stats.startTime || stats.endTime) && (
                                  <div className="flex justify-between text-[10px] text-muted-foreground">
                                    <span>{stats.startTime}</span>
                                    <span>{stats.endTime}</span>
                                  </div>
                                )}

                                {/* Expanded items list */}
                                {isExpanded && (
                                  <div className="mt-2 pt-2 border-t border-border space-y-1">
                                    {dayVisits.map((v) => {
                                      const icon = v.source === "job"
                                        ? <Wrench className="h-3 w-3 text-amber-600 shrink-0" />
                                        : v.source === "request"
                                        ? <ClipboardList className="h-3 w-3 text-blue-600 shrink-0" />
                                        : <Droplets className="h-3 w-3 text-emerald-600 shrink-0" />;
                                      
                                      const label = v.source === "job" && v.jobTitle
                                        ? v.jobTitle
                                        : v.source === "request"
                                        ? (v.requestType || v.jobTitle || "Request")
                                        : (v.locations?.customers?.name || v.locations?.name || "Unknown");

                                      const borderColor = v.source === "job"
                                        ? "border-l-amber-500"
                                        : v.source === "request"
                                        ? "border-l-blue-500"
                                        : "border-l-emerald-500";

                                      return (
                                        <div
                                          key={v.id}
                                          className={`flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-muted cursor-pointer text-[11px] border-l-2 ${borderColor}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (v.source === "visit") navigate(`/visit/${v.id}`);
                                            else if (v.source === "request") navigate(`/requests/${v.id}`);
                                            else navigate(`/jobs/${v.id}`);
                                          }}
                                        >
                                          {icon}
                                          <span className="truncate font-medium text-foreground">{label}</span>
                                          {v.source === "visit" && v.locations?.address && (
                                            <span className="text-muted-foreground truncate hidden xl:inline">{v.locations.address}</span>
                                          )}
                                          <Badge variant="outline" className="ml-auto text-[9px] px-1 py-0 h-4 shrink-0">
                                            {v.status}
                                          </Badge>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground h-full flex items-center justify-center">—</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    );
                  })
                )}
                </div>
              </div>
              )}
            </div>
          )}

          {/* Unscheduled Section */}
          {showUnscheduled && (
            <div className="mt-4 shrink-0">
              <div className="flex items-center gap-3 bg-primary rounded-t-lg px-4 py-2.5">
                <span className="text-sm font-bold text-primary-foreground">Unscheduled</span>
                <Select value={unscheduledFilter} onValueChange={(v) => setUnscheduledFilter(v as "requests" | "all")}>
                  <SelectTrigger className="w-40 h-8 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="requests">Requests</SelectItem>
                    <SelectItem value="all">All</SelectItem>
                  </SelectContent>
                </Select>
                <div className="ml-auto">
                  <button className="p-1.5 rounded hover:bg-primary-foreground/10 text-primary-foreground">
                    <Filter className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="border border-t-0 border-border rounded-b-lg divide-y divide-border max-h-[300px] overflow-y-auto">
                {(() => {
                  const filteredUnscheduled = unscheduledFilter === "requests"
                    ? unscheduledVisits.filter((u) => u.source === "request")
                    : unscheduledVisits;
                  return unscheduledError ? (
                  <QueryErrorState
                    variant="inline"
                    title="Couldn't load unscheduled work"
                    error={unscheduledError}
                    onRetry={() => setUnscheduledReload((n) => n + 1)}
                  />
                ) : filteredUnscheduled.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">No unscheduled items</p>
                ) : (
                  filteredUnscheduled.slice(0, 10).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center gap-3 px-4 py-3 hover:bg-muted/30 transition-colors cursor-pointer"
                      onClick={() => {
                        if (item.customer_id) navigate(`/customer/${item.customer_id}`);
                        else navigate("/jobs");
                      }}
                    >
                      {/* Drag handle placeholder */}
                      <div className="flex flex-col gap-0.5 text-muted-foreground cursor-grab">
                        <div className="flex gap-0.5">
                          <div className="h-1 w-1 rounded-full bg-current" />
                          <div className="h-1 w-1 rounded-full bg-current" />
                        </div>
                        <div className="flex gap-0.5">
                          <div className="h-1 w-1 rounded-full bg-current" />
                          <div className="h-1 w-1 rounded-full bg-current" />
                        </div>
                      </div>

                      {/* Type icon */}
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-warning/10 shrink-0">
                        <Wrench className="h-5 w-5 text-warning" />
                      </div>

                      {/* Type label */}
                      <div className="shrink-0 w-24">
                        <span className="text-sm font-medium text-primary">
                          {VISIT_TYPE_LABELS[item.visit_type] || item.visit_type}
                        </span>
                      </div>

                      {/* Customer / Location */}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-primary truncate">
                          {item.locations?.customers?.name || item.locations?.name || "Unknown"}
                        </p>
                        <p className="text-xs text-muted-foreground truncate">
                          {item.locations?.address}
                          {item.locations?.zip && ` ${item.locations.zip}`}
                        </p>
                      </div>

                      {/* Meta */}
                      <div className="text-right text-xs text-muted-foreground shrink-0">
                        {item.scheduled_date && (
                          <p>On: {format(new Date(item.scheduled_date + "T12:00:00"), "M/d/yy")}</p>
                        )}
                      </div>

                      <button className="p-1 rounded hover:bg-muted text-muted-foreground shrink-0">
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </div>
                  ))
                );
                })()}
              </div>
            </div>
          )}
        </div>

        {/* Map Panel */}
        {showMap && (
          <div className="rounded-lg border border-border overflow-hidden h-full min-h-[500px]">
            {mapKey ? (
              <ScheduleMap apiKey={mapKey} locations={allLocations} center={mapCenter} />
            ) : (
              <div className="flex items-center justify-center h-full text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
              </div>
            )}
          </div>
        )}
      </div>
    </div>{/* end desktop */}

    {/* Add Visit Dialog (shared) */}
      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Visit to Schedule</DialogTitle>
            <DialogDescription>Schedule a new pool visit</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Technician</Label>
              <Select value={addForm.agent_id} onValueChange={(v) => setAddForm((f) => ({ ...f, agent_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Select tech" /></SelectTrigger>
                <SelectContent>
                  {techs.map((t) => (
                    <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Location</Label>
              <Select value={addForm.property_id} onValueChange={(v) => setAddForm((f) => ({ ...f, property_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Select location" /></SelectTrigger>
                <SelectContent>
                  {locations.map((loc) => (
                    <SelectItem key={loc.id} value={loc.id}>
                      {loc.name} {loc.customers ? `(${loc.customers.name})` : ""} — {loc.address}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Date</Label>
              <Input type="date" value={addForm.scheduled_date} onChange={(e) => setAddForm((f) => ({ ...f, scheduled_date: e.target.value }))} />
            </div>
            <div>
              <Label>Visit Type</Label>
              <Select value={addForm.visit_type} onValueChange={(v) => setAddForm((f) => ({ ...f, visit_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(VISIT_TYPE_OPTIONS).map(([val, label]) => (
                    <SelectItem key={val} value={val}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Time (optional)</Label>
              <Input type="time" value={addForm.scheduled_time} onChange={(e) => setAddForm((f) => ({ ...f, scheduled_time: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)} disabled={addSaving}>Cancel</Button>
            <Button onClick={handleAdd} disabled={addSaving}>
              {addSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {addSaving ? "Adding..." : "Add Visit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ScheduleMap({ apiKey, locations, center }: {
  apiKey: string;
  locations: { lat: number; lng: number }[];
  center: { lat: number; lng: number };
}) {
  const { isLoaded } = useJsApiLoader({ googleMapsApiKey: apiKey, id: "google-maps-script" });
  if (!isLoaded) return <div className="flex items-center justify-center h-full text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /></div>;

  return (
    <GoogleMap mapContainerStyle={{ width: "100%", height: "100%" }} center={center} zoom={9}>
      {locations.map((l, i) => (
        <Marker key={i} position={l} />
      ))}
    </GoogleMap>
  );
}
