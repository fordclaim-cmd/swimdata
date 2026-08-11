import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useMapKey as __useMapKey } from "@/hooks/useMapKey";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { VISIT_TYPE_LABELS } from "@/lib/pool-data";
import { isValidCadenceDate } from "@/lib/visit-cadence";
import { format, addDays, subDays, startOfWeek, isSameDay, addWeeks, subWeeks, differenceInDays } from "date-fns";
import {
  ChevronLeft, ChevronRight, ChevronDown, Plus, Calendar as CalendarIcon, RefreshCw,
  MoreHorizontal, Wrench, Filter, Loader2, MapPin, ClipboardList, Droplets, CalendarDays,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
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
  scheduled_date: string;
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

// route_assignments.visit_frequency is stored as the DB enum
// {weekly, twice_weekly, biweekly, monthly, custom}, while visit-cadence.ts speaks the
// app's "*_maintenance" vocabulary. Without this bridge a row labelled "biweekly" falls
// through to the helper's 7-day default and gets serviced every week.
const CADENCE_FREQUENCY_ALIASES: Record<string, string> = {
  biweekly: "biweekly_maintenance",
  triweekly: "triweekly_maintenance",
};

export default function Schedule() {
  const { user, isAdmin } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [viewMode, setViewMode] = useState<"Week" | "Day">("Week");
  const [currentDate, setCurrentDate] = useState(new Date());
  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [visits, setVisits] = useState<VisitData[]>([]);
  const [unscheduledVisits, setUnscheduledVisits] = useState<UnscheduledItem[]>([]);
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
  const [addForm, setAddForm] = useState({ property_id: "", visit_type: "weekly_maintenance", scheduled_time: "", agent_id: "", scheduled_date: "" });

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
      if (isAdmin) {
        const { data } = await supabase.from("profiles").select("user_id, full_name").order("full_name");
        setTechs(data || []);
      } else if (user) {
        const { data } = await supabase.from("profiles").select("user_id, full_name").eq("user_id", user.id).single();
        if (data) setTechs([data]);
      }
    }
    if (user) loadTechs();
  }, [user, isAdmin]);

  // Load visits + jobs for the week, with JIT generation for the next 30 days
  const loadVisits = async () => {
    setLoading(true);

    const today = new Date();
    const thirtyDaysOut = addDays(today, 30);

    // JIT: for each day in the viewed week that is within the next 30 days,
    // create missing visits for assigned locations
    const jitDays = weekDays.filter((d) => {
      const diff = differenceInDays(d, today);
      return diff >= 0 && diff <= 30;
    });

    if (jitDays.length > 0) {
      // Read the assignments themselves, not the flattened `locations` view: the view
      // drops anchor_date, so there is no way to tell a bi-/tri-weekly pool's service
      // week from its off week and every assignment would materialise every week.
      const dayOfWeekValues = [...new Set(jitDays.map((d) => d.getDay()))];
      const assignQuery = supabase
        .from("route_assignments")
        .select("id, property_id, agent_id, visit_frequency, route_order, anchor_date, end_date, day_of_week, locations!inner(active)")
        .eq("active", true)
        .eq("locations.active", true)
        .in("day_of_week", dayOfWeekValues);

      if (!isAdmin) assignQuery.eq("agent_id", user!.id);

      const { data: assignments, error: assignError } = await assignQuery;
      if (assignError) console.warn("Schedule visit generation: assignments failed to load", assignError);

      if (assignments && assignments.length > 0) {
        // Get existing visits for these dates to avoid duplicates
        const jitStart = format(jitDays[0], "yyyy-MM-dd");
        const jitEnd = format(jitDays[jitDays.length - 1], "yyyy-MM-dd");
        const { data: existingVisits } = await supabase
          .from("visits")
          .select("agent_id, property_id, scheduled_date, route_assignment_id")
          .gte("scheduled_date", jitStart)
          .lte("scheduled_date", jitEnd);

        const existingKeys = new Set(
          (existingVisits || []).map((v: any) => `${v.agent_id}::${v.property_id}::${v.scheduled_date}`)
        );
        // RouteDashboard de-dupes on route_assignment_id + date, so honour that key too
        // or the two generators create a second copy of each other's visits.
        const existingAssignmentKeys = new Set(
          (existingVisits || [])
            .filter((v: any) => v.route_assignment_id)
            .map((v: any) => `${v.route_assignment_id}::${v.scheduled_date}`)
        );

        const newVisits: any[] = [];
        for (const day of jitDays) {
          const dow = day.getDay();
          const dateStr = format(day, "yyyy-MM-dd");
          const assignsForDay = assignments.filter((a: any) => a.day_of_week === dow);
          for (const a of assignsForDay as any[]) {
            // Only materialise on a real service date for this assignment's cadence.
            const freq = CADENCE_FREQUENCY_ALIASES[a.visit_frequency] ?? a.visit_frequency;
            if (!isValidCadenceDate(dateStr, a.anchor_date, freq, dow)) continue;
            // apply-route-changes retires a stop by stamping end_date, not by clearing
            // active, so an expired assignment would otherwise keep generating work.
            if (a.end_date && dateStr > a.end_date) continue;
            const key = `${a.agent_id}::${a.property_id}::${dateStr}`;
            const assignKey = `${a.id}::${dateStr}`;
            if (existingKeys.has(key) || existingAssignmentKeys.has(assignKey)) continue;
            newVisits.push({
              property_id: a.property_id,
              agent_id: a.agent_id,
              route_assignment_id: a.id,
              scheduled_date: dateStr,
              // visit_type is deliberately left to its column default: it is the
              // {recurring, one_off, callback} enum, not a frequency, and writing a
              // frequency label into it is rejected (22P02). The cadence now lives on
              // route_assignment_id, which every generated row carries.
              route_order: a.route_order ?? null,
              status: "scheduled" as const,
            });
            existingKeys.add(key);
            existingAssignmentKeys.add(assignKey);
          }
        }

        if (newVisits.length > 0) {
          // No named conflict target: the only unique index that covers a generated
          // visit is partial (route_assignment_id, scheduled_date WHERE
          // route_assignment_id is not null), and Postgres cannot infer a partial
          // index from a bare column list — naming one returns 42P10 and the whole
          // batch is rejected. Omitting it lets PostgREST emit a plain
          // ON CONFLICT DO NOTHING, which that index still protects.
          const { error: insertError } = await supabase
            .from("visits")
            .upsert(newVisits, { ignoreDuplicates: true });
          if (insertError) console.warn("Schedule visit generation: insert failed", insertError);
        }
      }
    }

    // Now fetch the actual data for the week
    const visitQuery = supabase
      .from("visits")
      .select("id, agent_id, property_id, scheduled_date, scheduled_time, status, visit_type, started_at, completed_at, locations(id, name, address, lat, lng, customers(name))")
      .gte("scheduled_date", startStr)
      .lte("scheduled_date", endStr)
      .order("scheduled_time", { ascending: true });

    if (!isAdmin) visitQuery.eq("agent_id", user!.id);

    const jobQuery = supabase
      .from("jobs")
      .select("id, assigned_agent_id, property_id, scheduled_date, scheduled_time, status, job_type, title, priority, completed_at, locations(id, name, address, lat, lng, customers(name))")
      .gte("scheduled_date", startStr)
      .lte("scheduled_date", endStr)
      .not("assigned_agent_id", "is", null);

    if (!isAdmin) jobQuery.eq("assigned_agent_id", user!.id);

    const requestQuery = supabase
      .from("requests")
      .select("id, assigned_to, title, request_type, scheduled_date, scheduled_time, status, locations(id, name, address, lat, lng, customers(name))")
      .gte("scheduled_date", startStr)
      .lte("scheduled_date", endStr)
      .not("assigned_to", "is", null)
      .not("status", "eq", "archived");

    if (!isAdmin) requestQuery.eq("assigned_to", user!.id);

    // Also pick up jobs where the current user is on the team (multi-tech assignments)
    const teamJobsPromise = (async () => {
      if (isAdmin) return { data: [] as any[] };
      const { data: tm } = await supabase
        .from("job_team_members")
        .select("job_id")
        .eq("agent_id", user!.id);
      const ids = (tm || []).map((r: any) => r.job_id);
      if (ids.length === 0) return { data: [] as any[] };
      return await supabase
        .from("jobs")
        .select("id, assigned_agent_id, property_id, scheduled_date, scheduled_time, status, job_type, title, priority, completed_at, locations(id, name, address, lat, lng, customers(name))")
        .in("id", ids)
        .gte("scheduled_date", startStr)
        .lte("scheduled_date", endStr);
    })();

    const [visitRes, jobRes, teamJobRes, requestRes] = await Promise.all([visitQuery, jobQuery, teamJobsPromise, requestQuery]);

    // Merge primary + team jobs, dedup by id, and ensure team jobs show on the current user's row
    const mergedJobsMap = new Map<string, any>();
    ((jobRes.data || []) as any[]).forEach((j) => mergedJobsMap.set(j.id, j));
    ((teamJobRes.data || []) as any[]).forEach((j) => {
      const existing = mergedJobsMap.get(j.id);
      // For non-admin, surface as their own row so it appears under their tech
      const row = !isAdmin ? { ...j, assigned_agent_id: user!.id } : j;
      if (!existing) mergedJobsMap.set(j.id, row);
    });
    const mergedJobs = Array.from(mergedJobsMap.values());

    const visitItems: VisitData[] = ((visitRes.data || []) as any[]).map((v) => ({
      ...v,
      source: "visit" as const,
    }));

    const jobItems: VisitData[] = mergedJobs.map((j) => ({
      id: j.id,
      agent_id: j.assigned_agent_id,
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

    const requestItems: VisitData[] = ((requestRes.data || []) as any[]).map((r) => ({
      id: r.id,
      agent_id: r.assigned_to,
      property_id: r.locations?.id || "",
      scheduled_date: r.scheduled_date,
      scheduled_time: r.scheduled_time || null,
      status: r.status,
      visit_type: "request",
      started_at: null,
      completed_at: null,
      source: "request" as const,
      jobTitle: r.title,
      requestType: r.request_type,
      locations: r.locations,
    }));

    setVisits([...visitItems, ...jobItems, ...requestItems]);
    setLoading(false);
  };

  useEffect(() => { if (user) loadVisits(); }, [user, startStr, endStr, isAdmin]);

  // Load unscheduled (visits with no agent or status issues)
  // Only re-run when the date range changes, not on every visits state change
  useEffect(() => {
    async function loadUnscheduled() {
      // For now, show jobs that are pending/unassigned
      const [{ data: jobData }, { data: reqData }] = await Promise.all([
        supabase
          .from("jobs")
          .select("id, job_type, property_id, customer_id, scheduled_date, locations(name, address, city, zip:zip, customers(name))")
          .in("status", ["pending", "scheduled"])
          .order("scheduled_date"),
        supabase
          .from("requests")
          .select("id, request_type, property_id, customer_id, scheduled_date, locations(name, address, city, zip:zip, customers(name))")
          .is("assigned_to", null)
          .not("status", "eq", "archived")
          .order("created_at"),
      ]);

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
        visit_type: r.request_type || "request",
        property_id: r.property_id,
        customer_id: r.customer_id,
        scheduled_date: r.scheduled_date,
        locations: r.locations,
        source: "request",
      }));
      setUnscheduledVisits([...requestItems, ...jobItems]);
    }
    loadUnscheduled();
  }, [startStr, endStr]);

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
  const goPrev = () => setCurrentDate((d) => viewMode === "Day" ? subDays(d, 1) : subWeeks(d, 1));
  const goNext = () => setCurrentDate((d) => viewMode === "Day" ? addDays(d, 1) : addWeeks(d, 1));

  // Add visit
  const openAdd = async () => {
    const { data } = await supabase.from("locations").select("*, customers(*)").eq("active", true).order("name");
    setLocations(data || []);
    setAddForm({ property_id: "", visit_type: "weekly_maintenance", scheduled_time: "", agent_id: techs[0]?.user_id || "", scheduled_date: format(new Date(), "yyyy-MM-dd") });
    setShowAdd(true);
  };

  const handleAdd = async () => {
    if (!addForm.property_id || !addForm.agent_id) {
      toast({ title: "Select location and tech", variant: "destructive" });
      return;
    }
    const { data: existingVisit } = await supabase
      .from("visits")
      .select("id")
      .eq("agent_id", addForm.agent_id)
      .eq("property_id", addForm.property_id)
      .eq("scheduled_date", addForm.scheduled_date)
      .maybeSingle();
    if (existingVisit) {
      toast({ title: "Duplicate visit", description: "This location is already scheduled for this technician on this date.", variant: "destructive" });
      return;
    }
    const { error } = await supabase.from("visits").insert({
      property_id: addForm.property_id,
      agent_id: addForm.agent_id,
      scheduled_date: addForm.scheduled_date,
      visit_type: addForm.visit_type as any,
      scheduled_time: addForm.scheduled_time || null,
      status: "scheduled" as const,
    });
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Visit added" });
    setShowAdd(false);
    loadVisits();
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

  // Group by tech for admin day/timeline view
  const mobileTechGroups = techs.map((tech) => ({
    tech,
    items: mobileDayVisits.filter((v) => v.agent_id === tech.user_id),
  })).filter((g) => g.items.length > 0 || isAdmin);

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
              {viewMode === "Day"
                ? format(currentDate, "EEEE, MMM d, yyyy")
                : `Week of ${format(weekDays[0], "MMM d")} – ${format(weekDays[6], "MMM d, yyyy")}`}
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
          {/* Day/Week toggle */}
          <div className="flex bg-muted rounded-xl p-0.5 gap-0.5">
            {(["Day", "Week"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setViewMode(m)}
                className={`px-3 py-1.5 rounded-[10px] text-xs font-semibold min-h-[36px] transition-colors ${
                  viewMode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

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
      {isAdmin && viewMode === "Week" && (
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
                {viewMode === "Day"
                  ? `Nothing scheduled for ${format(currentDate, "EEEE, MMM d")}.`
                  : "No stops for this day. Tap another day chip above."}
              </p>
            </div>
            {isAdmin && (
              <button
                onClick={openAdd}
                className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-yellow-500 text-white font-semibold text-sm min-h-[44px]"
              >
                <Plus className="h-4 w-4" strokeWidth={2.5} /> Add Visit
              </button>
            )}
          </div>
        ) : isAdmin ? (
          /* Admin: grouped by tech with collapsible sections */
          mobileTechGroups.map(({ tech, items }, techIdx) => {
            if (items.length === 0) return null;
            const isCollapsed = collapsedTechs.has(tech.user_id);
            const completed = items.filter((v) => v.status === "completed").length;
            return (
              <div key={tech.user_id} className="rounded-2xl border border-border bg-card overflow-hidden">
                {/* Tech section header */}
                <button
                  className="w-full flex items-center gap-3 px-4 py-3 min-h-[52px] hover:bg-muted/40 transition-colors"
                  onClick={() => toggleTechCollapse(tech.user_id)}
                >
                  <span
                    className="h-3 w-3 rounded-full shrink-0"
                    style={{ backgroundColor: TECH_COLORS[techIdx % TECH_COLORS.length] }}
                  />
                  <span
                    className="text-sm font-bold flex-1 text-left truncate"
                    style={{ color: TECH_COLORS[techIdx % TECH_COLORS.length] }}
                  >
                    {tech.full_name}
                  </span>
                  <span className="text-xs text-muted-foreground font-medium">
                    {completed}/{items.length}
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

      {/* Floating Action Button — admin only */}
      {isAdmin && (
        <button
          onClick={openAdd}
          className="fixed bottom-6 right-5 z-40 h-14 w-14 rounded-2xl bg-yellow-500 shadow-lg flex items-center justify-center hover:bg-yellow-400 active:scale-95 transition-all"
          aria-label="Add Visit"
        >
          <Plus className="h-6 w-6 text-white" strokeWidth={2.5} />
        </button>
      )}
    </div>

    {/* ═══════════════════════════════════════════════════════
        DESKTOP VIEW  (hidden below md)
    ════════════════════════════════════════════════════════ */}
    <div className="hidden md:block p-4 max-w-[1600px] mx-auto">
      {/* Header Banner */}
      <div className="rounded-2xl glass-panel overflow-hidden mb-4">
        <div className="pool-gradient px-4 py-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold text-white tracking-tight truncate">Schedule</h1>
            <p className="text-sm text-white/80 mt-0.5">
              {viewMode === "Day" ? format(currentDate, "EEEE, MMMM d, yyyy") : `Week of ${format(weekDays[0], "MMM d, yyyy")}`}
            </p>
          </div>
          <Button
            size="sm"
            onClick={openAdd}
            className="gap-2 shrink-0 bg-white/10 text-white border border-white/20 hover:bg-white/20 font-bold shadow-sm transition-colors"
          >
            <Plus className="h-4 w-4" /> Add
          </Button>
        </div>

        {/* Controls */}
        <div className="px-4 py-3 flex items-center justify-between flex-wrap gap-3 border-t border-border">
          <div className="flex items-center gap-3 flex-wrap">
            <Select value={viewMode} onValueChange={(v) => setViewMode(v as any)}>
              <SelectTrigger className="w-24 h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Week">Week</SelectItem>
                <SelectItem value="Day">Day</SelectItem>
              </SelectContent>
            </Select>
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

          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={showScheduled} onCheckedChange={(c) => setShowScheduled(!!c)} />
              <span className="text-foreground font-medium">Scheduled</span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={showUnscheduled} onCheckedChange={(c) => setShowUnscheduled(!!c)} />
              <span className="text-foreground font-medium">Unscheduled</span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={showMap} onCheckedChange={(c) => setShowMap(!!c)} />
              <span className="text-foreground font-medium">Map</span>
            </label>
          </div>
        </div>
      </div>

      <div className={`grid gap-4 ${showMap ? "grid-cols-1 xl:grid-cols-[1fr_400px]" : "grid-cols-1"}`}>
        {/* Schedule Grid */}
        <div className="overflow-x-auto">
          {showScheduled && (
            <div>
              {/* Filter row */}
              <div className="flex items-center gap-2 mb-2">
                <Filter className="h-4 w-4 text-muted-foreground" />
                <span className="text-xs font-medium text-muted-foreground">Filter Scheduled</span>
              </div>

              {viewMode === "Week" ? (
              /* Week Grid */
              <div className="border border-border rounded-xl bg-card overflow-hidden">
                {/* Day Headers */}
                <div className="grid" style={{ gridTemplateColumns: "160px repeat(7, 1fr)" }}>
                  <div className="bg-muted px-3 py-2 border-b border-r border-border" />
                  {weekDays.map((day, i) => {
                    const isToday = isSameDay(day, new Date());
                    return (
                      <div
                        key={i}
                        className={`px-2 py-2 border-b border-r border-border text-center last:border-r-0 cursor-pointer hover:bg-muted/80 transition-colors ${isToday ? "" : "bg-muted/50"}`}
                        onClick={() => {
                          setViewMode("Day");
                          setCurrentDate(day);
                        }}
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
                {loading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  techs.map((tech, techIdx) => (
                    <div key={tech.user_id} className="grid" style={{ gridTemplateColumns: "160px repeat(7, 1fr)" }}>
                      {/* Tech Name */}
                      <div className="px-3 py-3 border-b border-r border-border flex items-start">
                        <span className="text-sm font-semibold" style={{ color: TECH_COLORS[techIdx % TECH_COLORS.length] }}>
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
                            className={`px-2 py-2 border-b border-r border-border last:border-r-0 min-h-[90px] relative group ${hasVisits ? "cursor-pointer" : ""}`}
                            onClick={() => {
                              if (hasVisits) {
                                navigate(`/route/${tech.user_id}/${format(day, "yyyy-MM-dd")}`);
                              }
                            }}
                          >
                            {/* More menu */}
                            <button className="absolute top-1 right-1 p-0.5 rounded hover:bg-muted text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>

                            {hasVisits ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5">
                                  <div className="h-3 w-3 rounded-sm shrink-0" style={{ backgroundColor: TECH_COLORS[techIdx % TECH_COLORS.length] }} />
                                  <span className="text-sm font-bold text-foreground">{stats.completed} / {stats.total}</span>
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
                                  <div className="h-full rounded-full transition-all" style={{ width: `${progressPct}%`, backgroundColor: TECH_COLORS[techIdx % TECH_COLORS.length] }} />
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
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
              ) : (
              /* Day View */
              <div className="border border-border rounded-xl bg-card overflow-hidden">
                {/* Day Header */}
                <div className="bg-muted px-4 py-3 border-b border-border flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className={`text-lg font-bold ${
                      isSameDay(currentDate, new Date())
                        ? "bg-primary text-primary-foreground rounded-full w-8 h-8 flex items-center justify-center"
                        : "text-foreground"
                    }`}>
                      {format(currentDate, "d")}
                    </div>
                    <span className="text-sm font-medium text-muted-foreground">{format(currentDate, "EEEE")}</span>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setViewMode("Week")}>
                    ← Back to Week
                  </Button>
                </div>

                {loading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  techs.map((tech, techIdx) => {
                    const dayVisits = getVisitsForTechDay(tech.user_id, currentDate);
                    const stats = getTechDayStats(tech.user_id, currentDate);
                    const progressPct = stats.total > 0 ? (stats.completed / stats.total) * 100 : 0;

                    return (
                      <div key={tech.user_id} className="border-b border-border last:border-b-0">
                        {/* Tech header */}
                        <div
                          className="px-4 py-3 flex items-center gap-3 cursor-pointer hover:bg-muted/40 transition-colors"
                          onClick={() => dayVisits.length > 0 && navigate(`/route/${tech.user_id}/${format(currentDate, "yyyy-MM-dd")}`)}
                        >
                          <div className="h-3 w-3 rounded-sm shrink-0" style={{ backgroundColor: TECH_COLORS[techIdx % TECH_COLORS.length] }} />
                          <span className="text-sm font-semibold" style={{ color: TECH_COLORS[techIdx % TECH_COLORS.length] }}>
                            {tech.full_name}
                          </span>
                          <span className="text-sm font-bold text-foreground ml-auto">{stats.completed} / {stats.total}</span>
                          <div className="w-24 h-1.5 bg-muted rounded-full overflow-hidden">
                            <div className="h-full rounded-full transition-all" style={{ width: `${progressPct}%`, backgroundColor: TECH_COLORS[techIdx % TECH_COLORS.length] }} />
                          </div>
                        </div>

                        {/* Stops list */}
                        {dayVisits.length > 0 && (
                          <div className="px-4 pb-3 space-y-1">
                            {dayVisits.map((v) => {
                              const icon = v.source === "job"
                                ? <Wrench className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                                : v.source === "request"
                                ? <ClipboardList className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                                : <Droplets className="h-3.5 w-3.5 text-emerald-600 shrink-0" />;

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

                              const statusColor = v.status === "completed"
                                ? "bg-[hsl(var(--success))]/10 text-[hsl(var(--success))]"
                                : v.status === "in_progress"
                                ? "bg-warning/10 text-warning"
                                : "bg-muted text-muted-foreground";

                              return (
                                <div
                                  key={v.id}
                                  className={`flex items-center gap-2 px-3 py-2.5 rounded-lg hover:bg-muted/50 cursor-pointer border-l-2 ${borderColor}`}
                                  onClick={() => {
                                    if (v.source === "visit") navigate(`/visit/${v.id}`);
                                    else if (v.source === "request") navigate(`/requests/${v.id}`);
                                    else navigate(`/jobs/${v.id}`);
                                  }}
                                >
                                  {icon}
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-foreground truncate">{label}</p>
                                    {v.locations?.address && (
                                      <p className="text-xs text-muted-foreground truncate">{v.locations.address}</p>
                                    )}
                                  </div>
                                  {v.scheduled_time && (
                                    <span className="text-xs text-muted-foreground shrink-0">{formatTimeShort(v.scheduled_time)}</span>
                                  )}
                                  <Badge variant="outline" className={`text-[10px] px-1.5 py-0.5 shrink-0 ${statusColor}`}>
                                    {v.status}
                                  </Badge>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {dayVisits.length === 0 && (
                          <div className="px-4 pb-3">
                            <span className="text-xs text-muted-foreground">No stops</span>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
              )}
            </div>
          )}

          {/* Unscheduled Section */}
          {showUnscheduled && (
            <div className="mt-4">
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

              <div className="border border-t-0 border-border rounded-b-lg divide-y divide-border">
                {(() => {
                  const filteredUnscheduled = unscheduledFilter === "requests"
                    ? unscheduledVisits.filter((u) => u.source === "request")
                    : unscheduledVisits;
                  return filteredUnscheduled.length === 0 ? (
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
          <div className="rounded-lg border border-border overflow-hidden" style={{ height: 500 }}>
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
                  {Object.entries(VISIT_TYPE_LABELS).map(([val, label]) => (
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
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleAdd}>Add Visit</Button>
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
