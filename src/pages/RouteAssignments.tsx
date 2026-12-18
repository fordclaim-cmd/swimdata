import { useState, useEffect, useMemo, useRef, useCallback, memo, Fragment } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useMapKey } from "@/hooks/useMapKey";
import { useNavigate, useSearchParams } from "react-router-dom";
import { GoogleMap, useJsApiLoader, MarkerF, InfoWindowF, PolylineF } from "@react-google-maps/api";
import {
  Loader2, Plus, Minus, ChevronDown, ChevronUp, MapPin, X, Search, LocateFixed, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { fetchRouteTechs } from "@/lib/route-techs";
import { toDateOnlyString } from "@/lib/date-only";
import { paginateAll } from "@/lib/paginate";
import { parseRouteDateParam, parseRouteDayParam } from "@/lib/routes-url";
import { cn } from "@/lib/utils";
import type { Database } from "@/integrations/supabase/types";

type VisitFrequency = Database["public"]["Enums"]["visit_frequency"];

interface TechProfile {
  user_id: string;
  full_name: string;
}

interface RawLocationRow {
  id: string;
  name: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  day_of_week: number | null;
  visit_frequency: string | null;
  assigned_agent_id: string | null;
  monthly_service_client: boolean | null;
  customers: { name: string | null } | null;
}

interface RawAssignmentRow {
  id: string;
  property_id: string;
  agent_id: string | null;
  day_of_week: number | null;
  visit_frequency: string | null;
  route_order: number | null;
  end_date?: string | null;
  anchor_date?: string | null;
  locations: {
    id: string | null;
    name: string | null;
    address: string | null;
    lat: number | null;
    lng: number | null;
    customers: { name: string | null } | null;
  } | null;
}

interface LocationInfo {
  assignmentId: string;
  id: string;
  name: string;
  address: string;
  lat: number | null;
  lng: number | null;
  customerName: string | null;
  isUnroutedGap?: boolean;
}

interface DayAssignment {
  tech: TechProfile;
  poolCount: number;
  locations: LocationInfo[];
}

interface AssignmentsPinPoint {
  id: string;
  locationId: string;
  lat: number;
  lng: number;
  name: string;
  address: string;
  customerName: string | null;
  techId: string;
  techName: string;
  day: number;
  stopNumber: number;
}

interface AssignmentsRouteGroup {
  key: string;
  color: string;
  points: AssignmentsPinPoint[];
}

const UNASSIGNED_ROUTE_TECH = "unassigned";
const NO_ROUTE_DAY = -1;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TECH_COLORS = [
  "#2563eb", // blue
  "#16a34a", // green
  "#ea580c", // orange
  "#9333ea", // purple
  "#db2777", // pink
  "#0891b2", // cyan
  "#ca8a04", // amber
  "#dc2626", // red
  "#4f46e5", // indigo
  "#059669", // emerald
  "#d97706", // gold
  "#7c3aed", // violet
  "#0284c7", // sky
  "#65a30d", // lime
  "#e11d48", // rose
  "#0d9488", // teal
  "#991b1b", // crimson
  "#1d4ed8", // royal blue
  "#c026d3", // fuchsia
  "#475569", // slate
];
const UNASSIGNED_COLOR = "#d97706";
const DEFAULT_MAP_CENTER = { lat: 26.1224, lng: -80.1373 };

const VALID_FREQUENCIES = new Set<VisitFrequency>([
  "weekly",
  "twice_weekly",
  "three_times_weekly",
  "four_times_weekly",
  "biweekly",
  "monthly",
  "custom",
]);

function normalizeFrequency(raw: string | null | undefined): VisitFrequency {
  if (raw && VALID_FREQUENCIES.has(raw as VisitFrequency)) {
    return raw as VisitFrequency;
  }
  return "weekly";
}

function isValidDay(day: number | null | undefined): day is number {
  return typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6;
}

const sortRouteDays = (a: number, b: number) =>
  a === NO_ROUTE_DAY ? 1 : b === NO_ROUTE_DAY ? -1 : a - b;

const routeDayName = (day: number) =>
  day === NO_ROUTE_DAY ? "No route day" : DAYS[day] ?? "Unknown";

// Stable fallback hash when a tech isn't in the sorted roster map.
function fallbackColorForTech(userId: string): string {
  if (userId === UNASSIGNED_ROUTE_TECH) return UNASSIGNED_COLOR;
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = ((h << 5) - h + userId.charCodeAt(i)) | 0;
  return TECH_COLORS[Math.abs(h) % TECH_COLORS.length];
}

function parseInitialFilterDay(searchParams: URLSearchParams): string {
  const rawDay = searchParams.get("day");
  if (rawDay === String(NO_ROUTE_DAY)) return String(NO_ROUTE_DAY);
  const fromDay = parseRouteDayParam(rawDay);
  if (fromDay !== null) return fromDay;
  const fromDate = parseRouteDateParam(searchParams.get("date"));
  return fromDate ? String(fromDate.getDay()) : "all";
}

export default function RouteAssignments() {
  const { user, isAdmin, isReporter } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const mapKey = useMapKey();

  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [filterTech, setFilterTech] = useState(() => searchParams.get("tech") || "all");
  const [filterDay, setFilterDay] = useState(() => parseInitialFilterDay(searchParams));
  const [expandedDays, setExpandedDays] = useState<Set<number>>(() => {
    const initial = parseInitialFilterDay(searchParams);
    if (initial !== "all") return new Set([Number(initial)]);
    if (searchParams.get("tech") === UNASSIGNED_ROUTE_TECH) {
      return new Set([0, 1, 2, 3, 4, 5, 6, NO_ROUTE_DAY]);
    }
    return new Set([new Date().getDay(), NO_ROUTE_DAY]);
  });
  const [expandedTechs, setExpandedTechs] = useState<Set<string>>(new Set());
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [panRequest, setPanRequest] = useState<{ id: string; seq: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [allLocations, setAllLocations] = useState<RawLocationRow[]>([]);
  const [allAssignments, setAllAssignments] = useState<RawAssignmentRow[]>([]);
  // Per-tech-day mode: "add" | "remove" | null
  const [actionMode, setActionMode] = useState<Record<string, "add" | "remove" | null>>({});
  const [addSearch, setAddSearch] = useState<Record<string, string>>({});
  const addPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    async function loadData() {
      setLoading(true);
      try {
        const today = toDateOnlyString(new Date());
        // Paged: PostgREST caps at 1000 rows, which would silently hide pools.
        const [techList, locList, routeList] = await Promise.all([
          fetchRouteTechs(false),
          paginateAll<RawLocationRow>((from, to) =>
            supabase
              .from("locations")
              .select("id, name, address, lat, lng, day_of_week, visit_frequency, assigned_agent_id, monthly_service_client, customers(name)")
              .eq("active", true)
              .order("address")
              .order("id")
              .range(from, to),
          ),
          paginateAll<RawAssignmentRow>((from, to) =>
            supabase
              .from("route_assignments")
              .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, end_date, anchor_date, locations(id, name, address, lat, lng, customers(name))")
              .eq("active", true)
              .order("route_order")
              .order("id")
              .range(from, to),
          ),
        ]);
        const currentRoutes = routeList.filter(
          (r) =>
            (!r.end_date || r.end_date >= today) &&
            (!r.anchor_date || r.anchor_date <= today),
        );
        setTechs(techList);
        setAllLocations(locList);
        setAllAssignments(currentRoutes);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        toast.error("Couldn't load route assignments", { description: msg });
      } finally {
        setLoading(false);
      }
    }
    if (user) loadData();
  }, [user, isAdmin]);

  // Assign distinct hues by sorted tech order so large rosters don't collide onto a few colors.
  const techColorMap = useMemo(() => {
    const map = new Map<string, string>();
    const sorted = [...techs].sort(
      (a, b) => a.full_name.localeCompare(b.full_name) || a.user_id.localeCompare(b.user_id),
    );
    sorted.forEach((t, i) => {
      map.set(t.user_id, TECH_COLORS[i % TECH_COLORS.length]);
    });
    map.set(UNASSIGNED_ROUTE_TECH, UNASSIGNED_COLOR);
    return map;
  }, [techs]);

  const colorForTech = useCallback(
    (userId: string) => techColorMap.get(userId) ?? fallbackColorForTech(userId),
    [techColorMap],
  );

  // Sync tech & day filters to URL search params so switching /routes/* tabs preserves context.
  useEffect(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (filterTech && filterTech !== "all") next.set("tech", filterTech);
      else next.delete("tech");
      if (filterDay && filterDay !== "all") next.set("day", filterDay);
      else next.delete("day");
      next.delete("date");
      return next.toString() === prev.toString() ? prev : next;
    }, { replace: true });
  }, [filterTech, filterDay, setSearchParams]);

  // Auto-expand chosen day (or all days when focusing Unassigned) and clear stale pin selection.
  useEffect(() => {
    if (filterDay !== "all") {
      const dayNum = Number(filterDay);
      if (Number.isInteger(dayNum)) {
        setExpandedDays((prev) => (prev.has(dayNum) ? prev : new Set(prev).add(dayNum)));
      }
    } else if (filterTech === UNASSIGNED_ROUTE_TECH) {
      setExpandedDays(new Set([0, 1, 2, 3, 4, 5, 6, NO_ROUTE_DAY]));
    }
    setSelectedPinId(null);
  }, [filterDay, filterTech]);

  // Group current route assignments plus active monthly pools with no route assignment
  // so unassigned and no-route-day pools surface clearly in the overview.
  const { assignments, unassignedCount, noRouteDayCount } = useMemo(() => {
    const rows: (RawAssignmentRow & { _isUnroutedGap?: boolean })[] = [...allAssignments];
    const routedPropertyIds = new Set(rows.map((r) => r.property_id));

    for (const loc of allLocations) {
      if (!loc.id || !loc.monthly_service_client || routedPropertyIds.has(loc.id)) continue;
      rows.push({
        id: `unassigned-${loc.id}`,
        property_id: loc.id,
        agent_id: null,
        day_of_week: isValidDay(loc.day_of_week) ? loc.day_of_week : NO_ROUTE_DAY,
        visit_frequency: loc.visit_frequency,
        route_order: 9999,
        locations: {
          id: loc.id,
          name: loc.name,
          address: loc.address,
          lat: loc.lat,
          lng: loc.lng,
          customers: loc.customers,
        },
        _isUnroutedGap: true,
      });
    }

    const byDay = new Map<number, Map<string, (RawAssignmentRow & { _isUnroutedGap?: boolean })[]>>();
    let unassignedTotal = 0;
    let noDayTotal = 0;

    for (const row of rows) {
      const day = isValidDay(row.day_of_week) ? row.day_of_week : NO_ROUTE_DAY;
      const techId = row.agent_id || UNASSIGNED_ROUTE_TECH;
      if (techId === UNASSIGNED_ROUTE_TECH) unassignedTotal++;
      if (day === NO_ROUTE_DAY) noDayTotal++;

      let byTech = byDay.get(day);
      if (!byTech) {
        byTech = new Map();
        byDay.set(day, byTech);
      }
      const list = byTech.get(techId) ?? [];
      list.push(row);
      byTech.set(techId, list);
    }

    const grouped: Record<number, DayAssignment[]> = {};
    for (const [day, byTech] of byDay) {
      const dayAssignments: DayAssignment[] = [];
      for (const [techId, locs] of byTech) {
        const tech =
          techId === UNASSIGNED_ROUTE_TECH
            ? { user_id: UNASSIGNED_ROUTE_TECH, full_name: "Unassigned" }
            : techs.find((t) => t.user_id === techId);
        if (!tech) continue;

        dayAssignments.push({
          tech,
          poolCount: locs.length,
          locations: locs.map((l) => ({
            assignmentId: l.id,
            id: l.property_id,
            name: l.locations?.name || "Unnamed Pool",
            address: l.locations?.address || "",
            lat: l.locations?.lat ?? null,
            lng: l.locations?.lng ?? null,
            customerName: l.locations?.customers?.name || null,
            isUnroutedGap: l._isUnroutedGap,
          })),
        });
      }

      dayAssignments.sort((a, b) => {
        if (a.tech.user_id === UNASSIGNED_ROUTE_TECH) return 1;
        if (b.tech.user_id === UNASSIGNED_ROUTE_TECH) return -1;
        return a.tech.full_name.localeCompare(b.tech.full_name);
      });
      if (dayAssignments.length) grouped[day] = dayAssignments;
    }

    return {
      assignments: grouped,
      unassignedCount: unassignedTotal,
      noRouteDayCount: noDayTotal,
    };
  }, [allLocations, allAssignments, techs]);

  // Close add-search panel when clicking outside it
  useEffect(() => {
    const hasOpenAdd = Object.values(actionMode).some((m) => m === "add");
    if (!hasOpenAdd) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (target.closest("[data-add-toggle]")) return;
      if (addPanelRef.current && !addPanelRef.current.contains(target)) {
        setActionMode((prev) => {
          const next: typeof prev = {};
          for (const k in prev) next[k] = prev[k] === "add" ? null : prev[k];
          return next;
        });
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [actionMode]);

  // Optimistic: patch local state first, fire DB call, rollback on error.
  async function assignLocation(locationId: string, techId: string, day: number) {
    const location = allLocations.find((l) => l.id === locationId);
    const freq = normalizeFrequency(location?.visit_frequency);
    const tempAssignment: RawAssignmentRow = {
      id: `temp-${locationId}-${techId}-${day}-${Date.now()}`,
      property_id: locationId,
      agent_id: techId,
      day_of_week: day,
      visit_frequency: freq,
      route_order: (allAssignments.filter((a) => a.agent_id === techId && a.day_of_week === day).length || 0) + 1,
      locations: location
        ? {
            id: location.id,
            name: location.name,
            address: location.address,
            lat: location.lat,
            lng: location.lng,
            customers: location.customers,
          }
        : null,
    };
    setAllAssignments((curr) => [...curr, tempAssignment]);
    const { data, error } = await supabase
      .from("route_assignments")
      .insert({
        property_id: locationId,
        agent_id: techId,
        day_of_week: day,
        visit_frequency: freq,
        route_order: tempAssignment.route_order ?? 1,
      })
      .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, locations(id, name, address, lat, lng, customers(name))")
      .single();
    if (error) {
      setAllAssignments((curr) => curr.filter((a) => a.id !== tempAssignment.id));
      toast.error("Failed to assign: " + error.message);
      return;
    }
    if (data) {
      const inserted = data as unknown as RawAssignmentRow;
      setAllAssignments((curr) => curr.map((a) => (a.id === tempAssignment.id ? inserted : a)));
    }
    toast.success("Pool assigned");
  }

  async function unassignLocation(assignmentId: string) {
    const removedRow = allAssignments.find((a) => a.id === assignmentId);
    setAllAssignments((curr) => curr.filter((a) => a.id !== assignmentId));
    const today = toDateOnlyString(new Date());
    const { error } = await supabase
      .from("route_assignments")
      .update({ active: false, end_date: today })
      .eq("id", assignmentId);
    if (error) {
      if (removedRow) setAllAssignments((curr) => [...curr, removedRow]);
      toast.error("Failed to remove: " + error.message);
      return;
    }
    // Drop the visits already generated for this assignment.
    const { error: visitError } = await supabase
      .from("visits")
      .delete()
      .eq("route_assignment_id", assignmentId)
      .eq("status", "scheduled")
      .gte("scheduled_date", today);
    if (visitError) {
      toast.error("Removed from the route, but scheduled visits could not be cleared: " + visitError.message);
      return;
    }
    // Older visits were generated before route_assignment_id existed (or lost
    // the link on a rebuild). Clear unlinked scheduled visits for this property too.
    if (removedRow?.property_id) {
      const { error: orphanError } = await supabase
        .from("visits")
        .delete()
        .eq("property_id", removedRow.property_id)
        .is("route_assignment_id", null)
        .is("job_id", null)
        .eq("status", "scheduled")
        .gte("scheduled_date", today);
      if (orphanError) {
        toast.error("Removed from the route, but legacy scheduled visits could not be cleared: " + orphanError.message);
        return;
      }
    }
    toast.success("Pool removed from route");
  }

  const toggleDay = (day: number) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(day)) next.delete(day);
      else next.add(day);
      return next;
    });
  };

  const toggleTech = (key: string) => {
    setExpandedTechs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandAll = () => setExpandedDays(new Set([0, 1, 2, 3, 4, 5, 6, NO_ROUTE_DAY]));
  const collapseAll = () => {
    setExpandedDays(new Set());
    setExpandedTechs(new Set());
  };

  // Build colored route groups for the map: one polyline + colored markers per
  // (day, tech), honoring the same filters used in the list view.
  const routeGroups = useMemo<AssignmentsRouteGroup[]>(() => {
    const groups: AssignmentsRouteGroup[] = [];
    const days = Object.keys(assignments).map(Number).sort(sortRouteDays);
    for (const day of days) {
      if (filterDay !== "all" && day !== Number(filterDay)) continue;
      const dayAssignments = assignments[day] || [];
      dayAssignments.forEach((a) => {
        if (filterTech !== "all" && a.tech.user_id !== filterTech) return;
        const color = colorForTech(a.tech.user_id);
        const points: AssignmentsPinPoint[] = [];
        a.locations.forEach((l, idx) => {
          if (l.lat == null || l.lng == null) return;
          points.push({
            id: l.assignmentId,
            locationId: l.id,
            lat: l.lat,
            lng: l.lng,
            name: l.name,
            address: l.address,
            customerName: l.customerName,
            techId: a.tech.user_id,
            techName: a.tech.full_name,
            day,
            stopNumber: idx + 1,
          });
        });
        if (!points.length) return;
        groups.push({ key: `${day}-${a.tech.user_id}`, color, points });
      });
    }
    return groups;
  }, [assignments, filterDay, filterTech, colorForTech]);

  const mapCenter = useMemo(() => {
    let count = 0;
    let sLat = 0;
    let sLng = 0;
    for (const g of routeGroups) {
      for (const p of g.points) {
        sLat += p.lat;
        sLng += p.lng;
        count++;
      }
    }
    if (!count) return DEFAULT_MAP_CENTER;
    return { lat: sLat / count, lng: sLng / count };
  }, [routeGroups]);

  const routeFrameKey = `${filterTech}:${filterDay}`;

  const handleSelectPin = useCallback((point: AssignmentsPinPoint | null) => {
    if (!point) {
      setSelectedPinId(null);
      return;
    }
    setSelectedPinId(point.id);
    const techKey = `${point.day}-${point.techId}`;
    setExpandedDays((prev) => (prev.has(point.day) ? prev : new Set(prev).add(point.day)));
    setExpandedTechs((prev) => (prev.has(techKey) ? prev : new Set(prev).add(techKey)));
    window.setTimeout(() => {
      document.getElementById(`assign-stop-${point.id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 60);
  }, []);

  const handleLocatePin = useCallback((assignmentId: string) => {
    setSelectedPinId(assignmentId);
    setPanRequest((prev) => ({ id: assignmentId, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleOpenLocation = useCallback((locationId: string) => {
    navigate(`/location/${locationId}`);
  }, [navigate]);

  // Pre-bucket unassigned-able candidates by lowercased search keys once per allLocations change.
  const searchableLocations = useMemo(() => {
    return allLocations.map((l) => ({
      ...l,
      _addr: (l.address || "").toLowerCase(),
      _name: (l.name || "").toLowerCase(),
      _cust: (l.customers?.name || "").toLowerCase(),
    }));
  }, [allLocations]);

  const filteredDays = useMemo(() => {
    const days = Object.keys(assignments).map(Number).sort(sortRouteDays);
    if (filterDay !== "all") return days.filter((d) => d === Number(filterDay));
    return days;
  }, [assignments, filterDay]);

  return (
    <div className="p-4 w-full">
      {/* Header */}
      <div className="rounded-2xl glass-panel overflow-hidden mb-4">
        <div className="bg-card px-4 py-5 flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-bold text-heading tracking-normal truncate">Route Assignments</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Assign pools to technicians by day of week</p>
          </div>
          {!loading && (unassignedCount > 0 || noRouteDayCount > 0) && (
            <div className="flex items-center gap-2 flex-wrap">
              {unassignedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterTech(UNASSIGNED_ROUTE_TECH);
                    setFilterDay("all");
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                    filterTech === UNASSIGNED_ROUTE_TECH
                      ? "border-amber-500 bg-amber-100 text-amber-950 dark:bg-amber-900/40 dark:text-amber-100"
                      : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200",
                  )}
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {unassignedCount} unassigned pool{unassignedCount === 1 ? "" : "s"}
                </button>
              )}
              {noRouteDayCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterDay(String(NO_ROUTE_DAY));
                    setFilterTech("all");
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                    filterDay === String(NO_ROUTE_DAY)
                      ? "border-destructive bg-destructive/15 text-destructive"
                      : "border-destructive/40 bg-destructive/5 text-destructive hover:bg-destructive/10",
                  )}
                >
                  {noRouteDayCount} no route day
                </button>
              )}
              {(filterTech !== "all" || filterDay !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterTech("all");
                    setFilterDay("all");
                  }}
                  className="text-xs font-semibold text-primary hover:underline px-1.5"
                >
                  Clear filters
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4">
        <div className="rounded-2xl glass-panel overflow-hidden min-w-0">
          <div className="bg-card border-b border-border px-4 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-foreground tracking-tight">Weekly Assignments</h2>
              <div className="flex gap-2 text-[11px] font-semibold">
                <button type="button" onClick={expandAll} className="text-foreground hover:text-primary/80 transition-colors">+ Expand all</button>
                <span className="text-muted-foreground/50">·</span>
                <button type="button" onClick={collapseAll} className="text-foreground hover:text-primary/80 transition-colors">— Collapse all</button>
              </div>
            </div>
            <div className="flex gap-2">
              <Select value={filterTech} onValueChange={setFilterTech}>
                <SelectTrigger className="h-9 flex-1 text-xs">
                  <SelectValue placeholder="All Techs" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Techs</SelectItem>
                  <SelectItem value={UNASSIGNED_ROUTE_TECH}>
                    Unassigned{unassignedCount > 0 ? ` (${unassignedCount})` : ""}
                  </SelectItem>
                  {techs.map((t) => (
                    <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filterDay} onValueChange={setFilterDay}>
                <SelectTrigger className="h-9 flex-1 text-xs">
                  <SelectValue placeholder="All Days" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Days</SelectItem>
                  {DAYS.map((d, i) => (
                    <SelectItem key={i} value={String(i)}>{d}</SelectItem>
                  ))}
                  {noRouteDayCount > 0 && (
                    <SelectItem value={String(NO_ROUTE_DAY)}>
                      No route day ({noRouteDayCount})
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="p-3">
            {loading ? (
              <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : (
              <div className="space-y-2">
                {filteredDays.map((day) => {
                  const dayAssignments = assignments[day] || [];
                  const filtered = filterTech === "all"
                    ? dayAssignments
                    : dayAssignments.filter((a) => a.tech.user_id === filterTech);
                  if (!filtered.length) return null;
                  const isDayExpanded = expandedDays.has(day);
                  const isNoRouteDay = day === NO_ROUTE_DAY;

                  return (
                    <div key={day}>
                      <button
                        type="button"
                        onClick={() => toggleDay(day)}
                        className={cn(
                          "w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-semibold",
                          isNoRouteDay
                            ? "bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/30 dark:text-amber-200 dark:border-amber-800"
                            : "bg-muted text-foreground",
                        )}
                      >
                        <span className="flex items-center gap-2">
                          {routeDayName(day).toUpperCase()}
                          {isNoRouteDay && (
                            <Badge variant="outline" className="text-[10px] h-5 border-amber-400 text-amber-800 dark:text-amber-200">
                              Needs day
                            </Badge>
                          )}
                        </span>
                        {isDayExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </button>
                      {isDayExpanded && (
                        <div className="mt-1 space-y-1">
                          {filtered.map((a) => {
                            const techKey = `${day}-${a.tech.user_id}`;
                            const isTechExpanded = expandedTechs.has(techKey);
                            const isUnassignedGroup = a.tech.user_id === UNASSIGNED_ROUTE_TECH;

                            return (
                              <div key={a.tech.user_id}>
                                {/* Tech Row - Clickable */}
                                <button
                                  type="button"
                                  onClick={() => toggleTech(techKey)}
                                  className={cn(
                                    "w-full flex items-center justify-between rounded-lg border px-4 py-3 transition-colors",
                                    isUnassignedGroup
                                      ? "border-amber-300/80 bg-amber-50/50 hover:bg-amber-50 dark:border-amber-800/70 dark:bg-amber-950/20"
                                      : "border-border bg-card hover:bg-muted/50",
                                  )}
                                >
                                  <div className="flex items-center gap-3">
                                    <div
                                      className="h-4 w-4 rounded-sm shrink-0"
                                      style={{ backgroundColor: colorForTech(a.tech.user_id) }}
                                    />
                                    <span className="text-sm font-medium text-card-foreground">{a.tech.full_name}</span>
                                  </div>
                                  <div className="flex items-center gap-3">
                                    <span className="text-sm text-muted-foreground">
                                      {a.poolCount} pool{a.poolCount === 1 ? "" : "s"}
                                    </span>
                                    {isTechExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
                                  </div>
                                </button>

                                {/* Expanded Pool List */}
                                {isTechExpanded && (
                                  <div className="ml-6 mt-1 mb-2 space-y-2 border-l-2 border-border pl-3">
                                    {/* Add / Remove action buttons (only for assigned tech routes on valid days) */}
                                    {!isReporter && !isUnassignedGroup && !isNoRouteDay && (
                                      <div className="flex gap-2 pt-1">
                                        <Button
                                          size="sm"
                                          variant={actionMode[techKey] === "add" ? "default" : "outline"}
                                          className="h-7 text-xs"
                                          data-add-toggle
                                          onClick={() =>
                                            setActionMode((prev) => ({
                                              ...prev,
                                              [techKey]: prev[techKey] === "add" ? null : "add",
                                            }))
                                          }
                                        >
                                          <Plus className="mr-1 h-3.5 w-3.5" /> Add
                                        </Button>
                                        <Button
                                          size="sm"
                                          variant={actionMode[techKey] === "remove" ? "destructive" : "outline"}
                                          className="h-7 text-xs"
                                          onClick={() =>
                                            setActionMode((prev) => ({
                                              ...prev,
                                              [techKey]: prev[techKey] === "remove" ? null : "remove",
                                            }))
                                          }
                                        >
                                          <Minus className="mr-1 h-3.5 w-3.5" /> Remove
                                        </Button>
                                      </div>
                                    )}

                                    {/* Add mode: search pools to assign */}
                                    {actionMode[techKey] === "add" && (
                                      <div ref={addPanelRef} className="rounded-md border border-border bg-muted/30 p-2 space-y-2">
                                        <div className="relative">
                                          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                                          <Input
                                            placeholder="Search pools by address or customer..."
                                            value={addSearch[techKey] || ""}
                                            onChange={(e) =>
                                              setAddSearch((prev) => ({ ...prev, [techKey]: e.target.value }))
                                            }
                                            className="h-8 pl-7 text-xs"
                                            autoFocus
                                          />
                                        </div>
                                        <div className="max-h-64 overflow-y-auto space-y-0.5">
                                          {(() => {
                                            const q = (addSearch[techKey] || "").toLowerCase().trim();
                                            const candidates: typeof searchableLocations = [];
                                            for (const l of searchableLocations) {
                                              if (q && !l._addr.includes(q) && !l._name.includes(q) && !l._cust.includes(q)) continue;
                                              candidates.push(l);
                                              if (candidates.length >= 25) break;
                                            }
                                            if (!candidates.length) {
                                              return (
                                                <p className="text-xs text-muted-foreground px-2 py-3 text-center">
                                                  No pools found
                                                </p>
                                              );
                                            }
                                            return candidates.map((loc) => (
                                              <button
                                                key={loc.id}
                                                type="button"
                                                onClick={() => assignLocation(loc.id, a.tech.user_id, day)}
                                                className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-primary/10 transition-colors"
                                              >
                                                <Plus className="h-3.5 w-3.5 text-primary shrink-0" />
                                                <div className="min-w-0 flex-1">
                                                  <p className="text-xs font-medium text-foreground truncate">
                                                    {loc.name || loc.address || "Unnamed Pool"}
                                                  </p>
                                                  <p className="text-[10px] text-muted-foreground truncate">
                                                    {loc.address}
                                                  </p>
                                                </div>
                                              </button>
                                            ));
                                          })()}
                                        </div>
                                      </div>
                                    )}

                                    {/* Pool list */}
                                    {a.locations.map((loc) => (
                                      <div
                                        key={loc.assignmentId}
                                        id={`assign-stop-${loc.assignmentId}`}
                                        className={cn(
                                          "w-full flex items-center gap-2.5 rounded-md px-3 py-2 hover:bg-primary/5 transition-colors group",
                                          selectedPinId === loc.assignmentId && "bg-primary/10 ring-1 ring-primary",
                                        )}
                                      >
                                        {actionMode[techKey] === "remove" && !loc.isUnroutedGap ? (
                                          <button
                                            type="button"
                                            onClick={() => unassignLocation(loc.assignmentId)}
                                            className="h-11 w-11 md:h-6 md:w-6 rounded-full bg-destructive/10 hover:bg-destructive flex items-center justify-center shrink-0 group/btn"
                                            title="Remove from route"
                                            aria-label="Remove from route"
                                          >
                                            <X className="h-4 w-4 md:h-3.5 md:w-3.5 text-destructive group-hover/btn:text-destructive-foreground" />
                                          </button>
                                        ) : (
                                          <MapPin className="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary shrink-0" />
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => navigate(`/location/${loc.id}`)}
                                          className="min-w-0 flex-1 text-left"
                                        >
                                          <p className="text-sm text-foreground group-hover:text-primary truncate">
                                            {loc.address || loc.name}
                                          </p>
                                          {loc.customerName && (
                                            <p className="text-xs text-muted-foreground truncate">{loc.customerName}</p>
                                          )}
                                        </button>
                                        {loc.lat != null && loc.lng != null && (
                                          <button
                                            type="button"
                                            onClick={() => handleLocatePin(loc.assignmentId)}
                                            className="h-7 w-7 rounded-md flex items-center justify-center shrink-0 text-muted-foreground hover:text-primary hover:bg-primary/10 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                                            title="Show on map"
                                            aria-label="Show on map"
                                          >
                                            <LocateFixed className="h-3.5 w-3.5" />
                                          </button>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Map */}
        <div className="rounded-2xl glass-panel overflow-hidden lg:sticky lg:top-16 h-[600px] lg:h-[calc(100vh-8rem)]">
          {mapKey ? (
            <AssignmentsMap
              apiKey={mapKey}
              groups={routeGroups}
              center={mapCenter}
              routeFrameKey={routeFrameKey}
              selectedPinId={selectedPinId}
              panRequest={panRequest}
              onSelectPin={handleSelectPin}
              onOpenLocation={handleOpenLocation}
            />
          ) : (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function pinIcon(color: string, label: string, selected = false) {
  // Skimmer-style circular badge: solid colored circle with white stop number.
  // Size scales slightly with label length so 2–3 digit numbers stay legible.
  const base = label.length >= 3 ? 34 : label.length === 2 ? 30 : 26;
  const size = selected ? base + 6 : base;
  const r = size / 2 - 2;
  const fontSize = label.length >= 3 ? 12 : 13;
  const stroke = selected ? "#0f172a" : "white";
  const strokeWidth = selected ? 3 : 2;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}' viewBox='0 0 ${size} ${size}'>
    <circle cx='${size / 2}' cy='${size / 2}' r='${r}' fill='${color}' stroke='${stroke}' stroke-width='${strokeWidth}'/>
    <text x='${size / 2}' y='${size / 2 + fontSize / 3}' text-anchor='middle' font-family='Arial,sans-serif' font-size='${fontSize}' font-weight='700' fill='white'>${label}</text>
  </svg>`;
  return { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`, size };
}

const AssignmentsMap = memo(function AssignmentsMap({
  apiKey,
  groups,
  center,
  routeFrameKey,
  selectedPinId,
  panRequest,
  onSelectPin,
  onOpenLocation,
}: {
  apiKey: string;
  groups: AssignmentsRouteGroup[];
  center: { lat: number; lng: number };
  routeFrameKey: string;
  selectedPinId: string | null;
  panRequest: { id: string; seq: number } | null;
  onSelectPin: (point: AssignmentsPinPoint | null) => void;
  onOpenLocation: (locationId: string) => void;
}) {
  const { isLoaded } = useJsApiLoader({ googleMapsApiKey: apiKey, id: "google-maps-script" });
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const initialCenterRef = useRef(center);
  const framedKeyRef = useRef<string | null>(null);
  const mapOptions = useMemo<google.maps.MapOptions>(
    () => ({ center: initialCenterRef.current, zoom: 10 }),
    [],
  );

  const allPoints = useMemo(
    () => groups.flatMap((g) => g.points),
    [groups],
  );

  const fitRoutesBounds = useCallback(() => {
    if (!map || !allPoints.length) return;
    if (allPoints.length === 1) {
      map.panTo({ lat: allPoints[0].lat, lng: allPoints[0].lng });
      map.setZoom(14);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    allPoints.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
    map.fitBounds(bounds, 56);
  }, [map, allPoints]);

  useEffect(() => {
    if (!map || !allPoints.length) return;
    if (framedKeyRef.current === routeFrameKey) return;
    framedKeyRef.current = routeFrameKey;
    fitRoutesBounds();
  }, [map, routeFrameKey, allPoints.length, fitRoutesBounds]);

  useEffect(() => {
    if (!map || !panRequest) return;
    const target = allPoints.find((p) => p.id === panRequest.id);
    if (!target) return;
    map.panTo({ lat: target.lat, lng: target.lng });
    if ((map.getZoom() ?? 10) < 13) map.setZoom(14);
  }, [map, panRequest, allPoints]);

  const activePin = useMemo(
    () => (selectedPinId ? allPoints.find((p) => p.id === selectedPinId) ?? null : null),
    [selectedPinId, allPoints],
  );

  if (!isLoaded) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      {allPoints.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={fitRoutesBounds}
          className="absolute top-2.5 right-14 z-10 h-8 px-2.5 text-xs shadow-md bg-card/95 hover:bg-card"
          title="Recenter map to fit visible routes"
        >
          <LocateFixed className="mr-1.5 h-3.5 w-3.5" /> Fit routes
        </Button>
      )}
      <GoogleMap
        mapContainerStyle={{ width: "100%", height: "100%" }}
        options={mapOptions}
        onLoad={(m) => {
          framedKeyRef.current = null;
          setMap(m);
        }}
        onUnmount={() => {
          framedKeyRef.current = null;
          setMap(null);
        }}
        onClick={() => onSelectPin(null)}
      >
        {groups.map((g) => (
          <Fragment key={g.key}>
            {g.points.length > 1 && (
              <PolylineF
                key={`${g.key}-${g.points.map((p) => `${p.lat},${p.lng}`).join("|")}`}
                path={g.points.map((p) => ({ lat: p.lat, lng: p.lng }))}
                options={{
                  strokeColor: g.color,
                  strokeOpacity: 0.85,
                  strokeWeight: 3,
                  geodesic: true,
                }}
              />
            )}
            {g.points.map((p) => {
              const isSelected = selectedPinId === p.id;
              const pin = pinIcon(g.color, String(p.stopNumber), isSelected);
              return (
                <MarkerF
                  key={`${g.key}-${p.id}`}
                  position={{ lat: p.lat, lng: p.lng }}
                  title={`#${p.stopNumber} ${p.customerName || p.name} (${p.techName})`}
                  zIndex={isSelected ? 300 : p.stopNumber}
                  icon={{
                    url: pin.url,
                    scaledSize: new google.maps.Size(pin.size, pin.size),
                    anchor: new google.maps.Point(pin.size / 2, pin.size / 2),
                  }}
                  onClick={() => onSelectPin(p)}
                />
              );
            })}
          </Fragment>
        ))}
        {activePin && (
          <InfoWindowF
            position={{ lat: activePin.lat, lng: activePin.lng }}
            onCloseClick={() => onSelectPin(null)}
          >
            <div className="min-w-[190px] max-w-[250px] space-y-1 p-0.5 text-xs text-slate-900">
              <div className="font-bold">
                #{activePin.stopNumber} · {activePin.customerName || activePin.name}
              </div>
              {activePin.address && <div className="text-slate-600">{activePin.address}</div>}
              <div className="text-slate-500">
                {activePin.techName} · {routeDayName(activePin.day)}
              </div>
              <button
                type="button"
                onClick={() => onOpenLocation(activePin.locationId)}
                className="pt-1 font-semibold text-blue-700 hover:underline"
              >
                Open pool →
              </button>
            </div>
          </InfoWindowF>
        )}
      </GoogleMap>
    </div>
  );
}, (prev, next) =>
  prev.apiKey === next.apiKey &&
  prev.groups === next.groups &&
  prev.center.lat === next.center.lat &&
  prev.center.lng === next.center.lng &&
  prev.routeFrameKey === next.routeFrameKey &&
  prev.selectedPinId === next.selectedPinId &&
  prev.panRequest === next.panRequest &&
  prev.onSelectPin === next.onSelectPin &&
  prev.onOpenLocation === next.onOpenLocation,
);
