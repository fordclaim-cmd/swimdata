import { useState, useEffect, useMemo, useRef, memo, Fragment } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useNavigate } from "react-router-dom";
import { GoogleMap, useJsApiLoader, Marker, Polyline } from "@react-google-maps/api";
import { Loader2, Plus, Minus, ChevronDown, ChevronUp, MapPin, X, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { fetchRouteTechs } from "@/lib/route-techs";
import { toDateOnlyString } from "@/lib/date-only";
import { paginateAll } from "@/lib/paginate";

interface TechProfile {
  user_id: string;
  full_name: string;
}

interface LocationInfo {
  assignmentId: string;
  id: string;
  name: string;
  address: string;
  lat: number | null;
  lng: number | null;
  customerName: string | null;
}

interface DayAssignment {
  tech: TechProfile;
  poolCount: number;
  locations: LocationInfo[];
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TECH_COLORS = ["#22c55e", "#991b1b", "#ea580c", "#16a34a", "#2563eb", "#7c3aed", "#db2777"];

// Stable color per tech: hash the user_id into TECH_COLORS so the same tech
// always renders in the same color across days and the map.
function colorForTech(userId: string): string {
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = ((h << 5) - h + userId.charCodeAt(i)) | 0;
  return TECH_COLORS[Math.abs(h) % TECH_COLORS.length];
}
const DEFAULT_MAP_CENTER = { lat: 26.1224, lng: -80.1373 };

export default function RouteAssignments() {
  const { user, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [assignments, setAssignments] = useState<Record<number, DayAssignment[]>>({});
  const [filterTech, setFilterTech] = useState("all");
  const [filterDay, setFilterDay] = useState("all");
  const [expandedDays, setExpandedDays] = useState<Set<number>>(new Set([new Date().getDay()]));
  const [expandedTechs, setExpandedTechs] = useState<Set<string>>(new Set());
  const [mapKey, setMapKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [allLocations, setAllLocations] = useState<any[]>([]);
  const [allAssignments, setAllAssignments] = useState<any[]>([]);
  // Per-tech-day mode: "add" | "remove" | null
  const [actionMode, setActionMode] = useState<Record<string, "add" | "remove" | null>>({});
  const [addSearch, setAddSearch] = useState<Record<string, string>>({});
  const addPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    supabase.functions.invoke("maps-api").then(({ data, error }) => {
      // No key means the map silently doesn't render; without this the reason
      // never reached anyone.
      if (error) { console.error("Couldn't fetch the Maps API key", error); return; }
      if (data?.key) setMapKey(data.key);
    });
  }, []);

  useEffect(() => {
    async function loadData() {
      setLoading(true);
      try {
        // Paged: PostgREST caps at 1000 rows, which would silently hide pools.
        const [techList, locList, routeList] = await Promise.all([
          fetchRouteTechs(false),
          paginateAll((from, to) =>
            supabase
              .from("locations")
              .select("id, name, address, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name)")
              .eq("active", true)
              // Address is very nearly unique here but not actually so (one
              // duplicated address today), and "nearly" decides nothing at a
              // page boundary. Tie-break on id.
              .order("address")
              .order("id")
              .range(from, to)
          ),
          paginateAll((from, to) =>
            supabase
              .from("route_assignments")
              .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, locations(id, name, address, lat, lng, customers(name))")
              .eq("active", true)
              // route_order is 1..n per tech per day, so a whole week collapses
              // onto ~200 values and the 1000-row page boundary falls in the
              // middle of a pile of them. It decided nothing there: stops
              // duplicated onto one page and vanished from the map entirely.
              // Keep route_order first — it drives the polyline order — and
              // tie-break on the assignment id.
              .order("route_order")
              .order("id")
              .range(from, to)
          ),
        ]);
        setTechs(techList);
        setAllLocations(locList);
        setAllAssignments(routeList);
      } catch (err: any) {
        toast.error("Couldn't load route assignments", { description: err?.message || String(err) });
      } finally {
        setLoading(false);
      }
    }
    if (user) loadData();
  }, [user, isAdmin]);

  // Re-derive grouped assignments from allLocations + techs — single source of truth.
  // Replaces the old `reloadLocations()` regroup logic and runs on optimistic patches too.
  useEffect(() => {
    if (!techs.length && !allAssignments.length) return;
    const grouped: Record<number, DayAssignment[]> = {};
    for (let day = 0; day < 7; day++) {
      const dayLocs = allAssignments.filter((l: any) => l.day_of_week === day);
      if (!dayLocs.length) continue;
      const techMap = new Map<string, any[]>();
      for (const loc of dayLocs) {
        const techId = loc.agent_id || "unassigned";
        if (!techMap.has(techId)) techMap.set(techId, []);
        techMap.get(techId)!.push(loc);
      }
      const dayAssignments: DayAssignment[] = [];
      techMap.forEach((locs, techId) => {
        const tech = techs.find((t) => t.user_id === techId);
        if (!tech) return;
        dayAssignments.push({
          tech,
          poolCount: locs.length,
          locations: locs.map((l: any) => ({
            assignmentId: l.id,
            id: l.property_id,
            name: l.locations?.name || "Unnamed Pool",
            address: l.locations?.address || "",
            lat: l.locations?.lat ?? null,
            lng: l.locations?.lng ?? null,
            customerName: l.locations?.customers?.name || null,
          })),
        });
      });
      dayAssignments.sort((a, b) => a.tech.full_name.localeCompare(b.tech.full_name));
      if (dayAssignments.length) grouped[day] = dayAssignments;
    }
    setAssignments(grouped);
  }, [allAssignments, techs]);

  // Close add-search panel when clicking outside it
  useEffect(() => {
    const hasOpenAdd = Object.values(actionMode).some((m) => m === "add");
    if (!hasOpenAdd) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as HTMLElement;
      // Ignore clicks on Add toggle buttons themselves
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
    const prevAssignments = allAssignments;
    const location = allLocations.find((l) => l.id === locationId);
    const tempAssignment = {
      id: `temp-${locationId}-${techId}-${day}-${Date.now()}`,
      property_id: locationId,
      agent_id: techId,
      day_of_week: day,
      visit_frequency: location?.visit_frequency || "weekly_maintenance",
      route_order: (allAssignments.filter((a) => a.agent_id === techId && a.day_of_week === day).length || 0) + 1,
      locations: location,
    };
    setAllAssignments((curr) => [...curr, tempAssignment]);
    const { data, error } = await supabase
      .from("route_assignments")
      .insert({
        property_id: locationId,
        agent_id: techId,
        day_of_week: day,
        visit_frequency: (location?.visit_frequency || "weekly_maintenance") as any,
        route_order: tempAssignment.route_order,
      })
      .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, locations(id, name, address, lat, lng, customers(name))")
      .single();
    if (error) {
      // Roll back only this row — a blanket restore would wipe out any other
      // assignment added while this request was in flight.
      setAllAssignments((curr) => curr.filter((a) => a.id !== tempAssignment.id));
      toast.error("Failed to assign: " + error.message);
      return;
    }
    if (data) setAllAssignments((curr) => curr.map((a) => (a.id === tempAssignment.id ? data : a)));
    toast.success("Pool assigned");
  }

  async function unassignLocation(assignmentId: string) {
    const removedRow = allAssignments.find((a) => a.id === assignmentId);
    setAllAssignments((curr) => curr.filter((a) => a.id !== assignmentId));
    // Local calendar date, not UTC: after ~7pm Eastern, toISOString() already
    // reads tomorrow, which ended the assignment a day late and let today's
    // visit survive the cleanup below.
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
      // The assignment is closed but the tech app still reads `visits`.
      toast.error("Removed from the route, but scheduled visits could not be cleared: " + visitError.message);
      return;
    }
    // Older visits were generated before route_assignment_id existed (or lost
    // the link on a rebuild). Left behind they keep showing on the Routes
    // Dashboard while Route Builder shows nothing — the exact drift we fix.
    if (removedRow?.property_id) {
      await supabase
        .from("visits")
        .delete()
        .eq("property_id", removedRow.property_id)
        .is("route_assignment_id", null)
        .is("job_id", null)
        .eq("status", "scheduled")
        .gte("scheduled_date", today);
    }
    toast.success("Pool removed from route");
  }

  const toggleDay = (day: number) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      next.has(day) ? next.delete(day) : next.add(day);
      return next;
    });
  };

  const toggleTech = (key: string) => {
    setExpandedTechs((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  };

  const expandAll = () => setExpandedDays(new Set([0, 1, 2, 3, 4, 5, 6]));
  const collapseAll = () => { setExpandedDays(new Set()); setExpandedTechs(new Set()); };

  // Build markers + center from raw locations (skip the assignments regroup) so
  // optimistic patches don't bounce the map.
  const allVisibleLocations = useMemo(() => {
    const locs: { id: string; lat: number; lng: number }[] = [];
    for (const a of allAssignments) {
      const l = a.locations;
      if (l?.lat && l?.lng) locs.push({ id: a.id, lat: l.lat, lng: l.lng });
    }
    return locs;
  }, [allAssignments]);

  const mapCenter = useMemo(() => {
    if (!allVisibleLocations.length) return DEFAULT_MAP_CENTER;
    let sLat = 0, sLng = 0;
    for (const l of allVisibleLocations) { sLat += l.lat; sLng += l.lng; }
    return { lat: sLat / allVisibleLocations.length, lng: sLng / allVisibleLocations.length };
  }, [allVisibleLocations]);

  // Build colored route groups for the map: one polyline + colored markers per
  // (day, tech), honoring the same filters used in the list view.
  const routeGroups = useMemo(() => {
    const groups: { key: string; color: string; points: { id: string; lat: number; lng: number }[] }[] = [];
    const days = Object.keys(assignments).map(Number).sort();
    for (const day of days) {
      if (filterDay !== "all" && day !== parseInt(filterDay)) continue;
      const dayAssignments = assignments[day] || [];
      dayAssignments.forEach((a, i) => {
        if (filterTech !== "all" && a.tech.user_id !== filterTech) return;
        const color = colorForTech(a.tech.user_id);
        const points = a.locations
          .filter((l) => l.lat != null && l.lng != null)
          .map((l) => ({ id: l.assignmentId, lat: l.lat as number, lng: l.lng as number }));
        if (!points.length) return;
        groups.push({ key: `${day}-${a.tech.user_id}`, color, points });
      });
    }
    return groups;
  }, [assignments, filterDay, filterTech]);

  // Pre-bucket unassigned-able candidates by lowercased search keys once per
  // allLocations change. Per-tech filtering then reuses this without re-walking
  // the full list on every keystroke.
  const searchableLocations = useMemo(() => {
    return allLocations.map((l: any) => ({
      ...l,
      _addr: (l.address || "").toLowerCase(),
      _name: (l.name || "").toLowerCase(),
      _cust: (l.customers?.name || "").toLowerCase(),
    }));
  }, [allLocations]);

  const filteredDays = useMemo(() => {
    const days = Object.keys(assignments).map(Number).sort();
    if (filterDay !== "all") return days.filter((d) => d === parseInt(filterDay));
    return days;
  }, [assignments, filterDay]);

  return (
    <div className="p-4 w-full">
      <div className="flex items-start justify-between mb-4 flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-extrabold text-foreground tracking-tight">Route Assignments</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Assign pools to technicians by day of week</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4">
        <div className="rounded-2xl glass-panel overflow-hidden min-w-0">
          <div className="pool-gradient px-4 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-primary-foreground tracking-tight">Weekly Assignments</h2>
              <div className="flex gap-2 text-[11px] font-semibold">
                <button onClick={expandAll} className="text-primary-foreground hover:text-primary-foreground/80 transition-colors">+ Expand all</button>
                <span className="text-primary-foreground/40">·</span>
                <button onClick={collapseAll} className="text-primary-foreground hover:text-primary-foreground/80 transition-colors">— Collapse all</button>
              </div>
            </div>
            <div className="flex gap-2">
              <Select value={filterTech} onValueChange={setFilterTech}>
                <SelectTrigger className="h-9 flex-1 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground text-xs [&>svg]:text-primary-foreground/70">
                  <SelectValue placeholder="All Techs" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Techs</SelectItem>
                  {techs.map((t) => (
                    <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filterDay} onValueChange={setFilterDay}>
                <SelectTrigger className="h-9 flex-1 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground text-xs [&>svg]:text-primary-foreground/70">
                  <SelectValue placeholder="All Days" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Days</SelectItem>
                  {DAYS.map((d, i) => (
                    <SelectItem key={i} value={String(i)}>{d}</SelectItem>
                  ))}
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

                return (
                  <div key={day}>
                    <button
                      onClick={() => toggleDay(day)}
                      className="w-full flex items-center justify-between px-3 py-2 bg-muted rounded-lg text-sm font-semibold text-foreground"
                    >
                      <span>{DAYS[day].toUpperCase()}</span>
                      {isDayExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    {isDayExpanded && (
                      <div className="mt-1 space-y-1">
                        {filtered.map((a, i) => {
                          const techKey = `${day}-${a.tech.user_id}`;
                          const isTechExpanded = expandedTechs.has(techKey);

                          return (
                            <div key={a.tech.user_id}>
                              {/* Tech Row - Clickable */}
                              <button
                                onClick={() => toggleTech(techKey)}
                                className="w-full flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3 hover:bg-muted/50 transition-colors"
                              >
                                <div className="flex items-center gap-3">
                                  <div
                                    className="h-4 w-4 rounded-sm shrink-0"
                                    style={{ backgroundColor: colorForTech(a.tech.user_id) }}
                                  />
                                  <span className="text-sm font-medium text-card-foreground">{a.tech.full_name}</span>
                                </div>
                                <div className="flex items-center gap-3">
                                  <span className="text-sm text-muted-foreground">{a.poolCount} pools</span>
                                  {isTechExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
                                </div>
                              </button>

                              {/* Expanded Pool List */}
                              {isTechExpanded && (
                                <div className="ml-6 mt-1 mb-2 space-y-2 border-l-2 border-border pl-3">
                                  {/* Add / Remove action buttons */}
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
                                           const candidates: any[] = [];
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
                                           return candidates.map((loc: any) => {
                                             return (
                                              <button
                                                key={loc.id}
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
                                            );
                                          });
                                        })()}
                                      </div>
                                    </div>
                                  )}

                                  {/* Pool list */}
                                  {a.locations.map((loc) => (
                                    <div
                                      key={loc.assignmentId}
                                      className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 hover:bg-primary/5 transition-colors group"
                                    >
                                      {actionMode[techKey] === "remove" ? (
                                        <button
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
                                        onClick={() => navigate(`/location/${loc.id}`)}
                                        className="min-w-0 flex-1 text-left"
                                      >
                                        <p className="text-sm text-foreground group-hover:text-primary truncate">
                                          {loc.address}
                                        </p>
                                        {loc.customerName && (
                                          <p className="text-xs text-muted-foreground truncate">{loc.customerName}</p>
                                        )}
                                      </button>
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
        <div className="rounded-2xl glass-panel overflow-hidden lg:sticky lg:top-4 h-[600px] lg:h-[calc(100vh-7rem)]">
          {mapKey ? (
            <AssignmentsMap apiKey={mapKey} groups={routeGroups} center={mapCenter} />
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

function pinIcon(color: string, label: string) {
  // Skimmer-style circular badge: solid colored circle with white stop number.
  // Size scales slightly with label length so 2–3 digit numbers stay legible.
  const size = label.length >= 3 ? 34 : label.length === 2 ? 30 : 26;
  const r = size / 2 - 2;
  const fontSize = label.length >= 3 ? 12 : 13;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}' viewBox='0 0 ${size} ${size}'>
    <circle cx='${size / 2}' cy='${size / 2}' r='${r}' fill='${color}' stroke='white' stroke-width='2'/>
    <text x='${size / 2}' y='${size / 2 + fontSize / 3}' text-anchor='middle' font-family='Arial,sans-serif' font-size='${fontSize}' font-weight='700' fill='white'>${label}</text>
  </svg>`;
  return { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`, size };
}

const AssignmentsMap = memo(function AssignmentsMap({ apiKey, groups, center }: {
  apiKey: string;
  groups: { key: string; color: string; points: { id: string; lat: number; lng: number }[] }[];
  center: { lat: number; lng: number };
}) {
  const { isLoaded } = useJsApiLoader({ googleMapsApiKey: apiKey, id: "google-maps-script" });
  if (!isLoaded) return <div className="flex items-center justify-center h-full text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /></div>;

  return (
    <GoogleMap mapContainerStyle={{ width: "100%", height: "100%" }} center={center} zoom={10}>
      {groups.map((g) => (
        <Fragment key={g.key}>
          <Polyline
            path={g.points.map((p) => ({ lat: p.lat, lng: p.lng }))}
            options={{
              strokeColor: g.color,
              strokeOpacity: 0.85,
              strokeWeight: 3,
              geodesic: true,
            }}
          />
          {g.points.map((p, idx) => (
            (() => {
              const pin = pinIcon(g.color, String(idx + 1));
              return (
                <Marker
                  key={`${g.key}-${p.id}`}
                  position={{ lat: p.lat, lng: p.lng }}
                  icon={{
                    url: pin.url,
                    scaledSize: new google.maps.Size(pin.size, pin.size),
                    anchor: new google.maps.Point(pin.size / 2, pin.size / 2),
                  } as any}
                />
              );
            })()
          ))}
        </Fragment>
      ))}
    </GoogleMap>
  );
}, (prev, next) =>
  prev.apiKey === next.apiKey &&
  prev.groups === next.groups && // identity check — useMemo above keeps stable refs
  prev.center.lat === next.center.lat &&
  prev.center.lng === next.center.lng,
);
