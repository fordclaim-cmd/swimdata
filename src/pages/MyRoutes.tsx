import { isMissedStop } from "@/lib/visit-status";
import { openNavigation, getNavigationUrl, getMultiStopNavigationUrl, serviceDaysOf } from "@/lib/pool-data";
import { markVisitNavigated } from "@/lib/visit-start";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MapPin, Calendar, ChevronRight, Loader2, Clock, Wrench, ClipboardList, Map as MapIcon, CheckCircle2, PlayCircle, Navigation, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import { format } from "date-fns";
import { cacheGet, cacheSet, formatCachedAt } from "@/lib/offline-cache";
import { cacheLocationDetail, cacheVisitDetail } from "@/lib/offline-route-cache";
import { invalidateWorkOrderRelated } from "@/lib/query-keys";
import { resolveLocationNames } from "@/lib/location-embed";
import PullToRefresh from "@/components/PullToRefresh";
import { ActiveJobClockBanner, JobClockButton } from "@/components/JobClockControl";
import { toast } from "sonner";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

// Race any Supabase call against a hard timeout so the UI never hangs offline.
function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}

const DAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// The name/address/city/state/zip every stop row prints, read off `properties`
// with the `locations` view's column names aliased back on. The view would add
// three laterals per row for pool, route and agreement data nothing here shows.
const STOP_LOCATION =
  "locations:properties(name:nickname,address:line1,city,state,zip:postal_code,customers(name))";

interface Loc {
  id: string;
  name: string;
  address: string;
  city: string | null;
  state: string | null;
  day_of_week: number;
  /** Every weekday this tech services the pool. A 3x-weekly pool has three. */
  service_days?: number[];
  customers: { name: string } | null;
}

/** A `locations` row as it comes back with its route assignments still nested. */
type FetchedLoc = Omit<Loc, "service_days"> & {
  route_assignments?: { day_of_week: number | null }[] | null;
};

interface VisitRow {
  id: string;
  scheduled_time: string | null;
  status: string;
  property_id: string;
  route_order?: number | null;
  locations: { name: string; address: string; city?: string | null; state?: string | null; zip?: string | null; customers: { name: string } | null } | null;
}

interface ExtraStop {
  id: string;
  kind: "job" | "request";
  title: string | null;
  scheduled_time: string | null;
  locationName: string;
  address: string;
  badge: string;
  description?: string | null;
  status?: string | null;
  route_order?: number | null;
}

// Unified stop shown in the single ordered "Today" list (matches desktop).
interface UnifiedStop {
  id: string;
  kind: "visit" | "job" | "request";
  recordId: string;
  name: string;
  address: string;
  description?: string | null;
  badge?: string | null;
  status: string;
  scheduled_time: string | null;
  route_order: number;
}

// Stable empty-array singletons. A fresh `[]` written inline as a fallback gets
// a new identity on every render, which propagates through the useMemo below
// into a setState effect and spins forever -- React gives up at 50 nested
// updates with "Maximum update depth exceeded". These are shared and frozen so
// the identity never changes while a query is still undefined.
const NO_LOCATIONS: Loc[] = [];
const NO_VISITS: VisitRow[] = [];
const NO_EXTRAS: ExtraStop[] = [];

export default function MyRoutes() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Tech's assigned active locations
  const { data: locations = NO_LOCATIONS, isLoading: locsLoading } = useQuery({
    queryKey: ["my-routes-locations", user?.id],
    enabled: !!user,
    queryFn: async () => {
      // Offline-first: skip the network entirely if no connection
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const cached = cacheGet<Loc[]>("my-routes-locations", { userId: user!.id });
        return cached?.data ?? [];
      }
      // Paged: this is the tech's whole pool list, and the busiest route in the
      // volume tenant is already at 762 of PostgREST's 1000-row ceiling. Unpaged
      // it would start dropping the tail of a growing route with no error and no
      // empty state — the pools would just stop existing in the app. address is
      // not unique (a duplex, a re-typed address), so the id breaks the ties
      // that offset paging would otherwise resolve differently per page.
      // paginateAll throws rather than returning {error}, so it is folded back
      // into the {data,error} shape the offline fallback below already reads.
      const raced = await raceTimeout(
        paginateAll<any>((from, to) =>
          supabase
            .from("locations")
            // Stays on the view for the address block, but the route data comes
            // from the EMBED, not the view's scalars. The view's route lateral
            // is `ORDER BY created_at, id LIMIT 1`, so `day_of_week` is one of
            // this pool's days and `assigned_agent_id` is one of its techs.
            // MEASURED on the volume tenant, organic rows only: this tech holds
            // 928 active assignments across 758 pools, so the scalar hides 170
            // of their own service days — a Mon/Wed/Fri pool renders as Monday
            // while the same screen calls it "3x weekly".
            // The embed is filtered rather than the outer row: `!inner` keeps a
            // pool when ANY active assignment on it is this tech's, and the
            // nested rows carry every day they work it. PostgREST nests a
            // to-many embed instead of multiplying the outer row, so one pool is
            // still one row and range paging stays exact.
            .select("id, name, address, city, state, day_of_week, route_assignments!inner(day_of_week, agent_id, active), customers(name)")
            .eq("active", true)
            .eq("route_assignments.agent_id", user!.id)
            .eq("route_assignments.active", true)
            .order("address")
            .order("id")
            .range(from, to),
        ).then(
          (rows) => ({ data: rows, error: null }),
          (error) => ({ data: null, error }),
        )
      );
      if ((raced as any).__timeout || (raced as any).error) {
        const cached = cacheGet<Loc[]>("my-routes-locations", { userId: user!.id });
        return cached?.data ?? [];
      }
      const { data } = raced as { data: any };
      // Flatten the embed to the day list the screen groups on and drop the
      // nested rows: the offline cache holds this verbatim, and a shape it
      // already understands survives a version skew better than raw joins.
      const rows = ((data || []) as unknown as FetchedLoc[]).map(({ route_assignments, ...loc }) => ({
        ...loc,
        service_days: serviceDaysOf({ day_of_week: loc.day_of_week, route_assignments }),
      })) as Loc[];
      rows.forEach((loc) => cacheLocationDetail(loc));
      cacheSet("my-routes-locations", rows, user!.id);
      return rows;
    },
    retry: false,
  });

  // Today's scheduled visits for this tech
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const { data: todayVisitsResult, isLoading: visitsLoading } = useQuery({
    queryKey: ["my-routes-today-visits", user?.id, todayStr],
    enabled: !!user,
    queryFn: async () => {
      const cacheName = `my-routes-today-visits-${todayStr}`;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const cached = cacheGet<VisitRow[]>(cacheName, { userId: user!.id });
        if (cached) return { rows: cached.data, fromCache: true, savedAt: cached.savedAt };
        return { rows: [], fromCache: false, savedAt: Date.now() };
      }
      const raced = await raceTimeout(
        supabase
          .from("visits")
          // The stop row prints a name, an address and a city/state/zip, all plain
          // columns on `properties`. Asking the `locations` view for them bought
          // three per-row laterals whose output nothing here reads.
          .select("id, scheduled_time, status, property_id, route_order, " + STOP_LOCATION)
          .eq("agent_id", user!.id)
          .eq("scheduled_date", todayStr)
          // A cancelled stop is not work: a visit parked by a route move
          // ('[route-move] '), one whose job was trashed ('[job-trash] '), or
          // one cancelled when its technician was removed. RouteDashboard
          // already hides them; the tech's own day listed them as live stops.
          .neq("status", "cancelled")
          .order("route_order", { ascending: true })
      );
      if ((raced as any).__timeout || (raced as any).error) {
        const cached = cacheGet<VisitRow[]>(cacheName, { userId: user!.id });
        if (cached) return { rows: cached.data, fromCache: true, savedAt: cached.savedAt };
        return { rows: [], fromCache: false, savedAt: Date.now() };
      }
      const { data } = raced as { data: any };
      // `properties.nickname` is blank on most pools; the view folded in the
      // street line, and the row still expects that one `name`.
      const rows = resolveLocationNames((data || []) as unknown as VisitRow[]);
      rows.forEach(cacheVisitDetail);
      cacheSet(cacheName, rows, user!.id);
      return { rows, fromCache: false, savedAt: Date.now() };
    },
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const todayVisits = todayVisitsResult?.rows ?? NO_VISITS;
  const fromCache = todayVisitsResult?.fromCache ?? false;
  const cachedAt = todayVisitsResult?.savedAt;

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Today's assigned jobs + requests (work orders) for this tech
  const { data: extras = NO_EXTRAS } = useQuery({
    queryKey: ["my-routes-today-extras", user?.id, todayStr],
    enabled: !!user,
    queryFn: async () => {
      const cacheName = `my-routes-today-extras-${todayStr}`;
      const cached = cacheGet<ExtraStop[]>(cacheName, {
        userId: user!.id,
        ttlMs: 7 * 24 * 60 * 60 * 1000,
      });
      if (typeof navigator !== "undefined" && !navigator.onLine) return cached?.data ?? [];
      const raced = await raceTimeout(Promise.all([
        supabase
          .from("jobs")
          .select("id, title, job_type, scheduled_time, status, route_order, customers(name, address, city, state, zip), " + STOP_LOCATION)
          .eq("assigned_agent_id", user!.id)
          .eq("scheduled_date", todayStr)
          // A trashed job is not work. Without this the tech's route listed jobs
          // an office user had already deleted, and the tech would drive to them
          // and clock payroll against them. `deleted_at` is a soft-delete
          // tombstone; a live job has it null.
          .is("deleted_at", null)
          .in("status", ["unscheduled", "scheduled", "in_progress", "complete"]),
        supabase
          .from("work_orders")
          .select("id, title, description, work_order_type, scheduled_time, status, route_order, location_override, customers(name, address, city, state, zip), " + STOP_LOCATION)
          .eq("assigned_to", user!.id)
          .eq("scheduled_date", todayStr)
          .not("status", "in", "(closed,cancelled)"),
      ]));
      if ((raced as any).__timeout) return cached?.data ?? [];
      const [jobsRes, reqRes] = raced as any;
      if (jobsRes.error && reqRes.error) return cached?.data ?? [];
      if (!jobsRes.error) resolveLocationNames(jobsRes.data || []);
      if (!reqRes.error) resolveLocationNames(reqRes.data || []);
      const jobs: ExtraStop[] = ((jobsRes.data as any[]) || []).map((j) => ({
        id: j.id,
        kind: "job",
        title: j.title,
        scheduled_time: j.scheduled_time,
        locationName: j.customers?.name || j.locations?.customers?.name || j.locations?.name || j.title || "Job",
        // Fall back to the customer's own address when no property is linked.
        address: j.locations?.address || j.customers?.address || "",
        badge: j.job_type || "Job",
        status: j.status === "complete" ? "completed" : j.status,
        route_order: j.route_order ?? 9999,
      }));
      const reqs: ExtraStop[] = ((reqRes.data as any[]) || []).map((r) => ({
        id: r.id,
        kind: "request",
        title: r.title,
        scheduled_time: r.scheduled_time,
        locationName: r.customers?.name || r.locations?.customers?.name || r.locations?.name || r.title || "Work Order",
        address:
          (r.location_override as any)?.address ||
          r.locations?.address ||
          r.customers?.address ||
          "",
        badge: r.work_order_type || "Work Order",
        description: r.description ?? null,
        status: r.status,
        route_order: r.route_order ?? 9998,
      }));
      const rows = [...jobs, ...reqs];
      cacheSet(cacheName, rows, user!.id);
      return rows;
    },
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  // Live-sync: reorders made on desktop should appear immediately here.
  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      queryClient.invalidateQueries({ queryKey: ["my-routes-today-visits", user.id, todayStr] });
      queryClient.invalidateQueries({ queryKey: ["my-routes-today-extras", user.id, todayStr] });
    };
    const channel = supabase
      .channel(`my-routes-${user.id}-${todayStr}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "visits" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "jobs" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "work_orders" }, refresh)
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user?.id, todayStr, queryClient]);

  const todayDay = new Date().getDay();

  // Group locations by every day they are serviced, not by one of them.
  // A pool belongs in as many buckets as it has route assignments for this
  // tech: Mon/Wed/Fri is three appearances, which is what "3x weekly" means and
  // what the tech drives. `serviceDaysOf` falls back to the single scalar for a
  // row that came from the offline cache before the day list was stored.
  const byDay = useMemo(() => {
    const groups: Record<number, Loc[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
    locations.forEach((l) => {
      serviceDaysOf(l).forEach((day) => {
        if (groups[day]) groups[day].push(l);
      });
    });
    return groups;
  }, [locations]);

  const loading = locsLoading || visitsLoading;

  // One ordered list of every stop (visits + jobs + work orders), like desktop.
  const serverStops: UnifiedStop[] = useMemo(() => {
    const v: UnifiedStop[] = todayVisits.map((row) => ({
      id: `visit-${row.id}`,
      kind: "visit",
      recordId: row.id,
      name: row.locations?.customers?.name || row.locations?.name || "—",
      address: row.locations
        ? [row.locations.address, row.locations.city, [row.locations.state || "FL", row.locations.zip].filter(Boolean).join(" "), "USA"].filter(Boolean).join(", ")
        : "",
      status: row.status,
      scheduled_time: row.scheduled_time,
      route_order: row.route_order ?? 9999,
    }));
    const e: UnifiedStop[] = (extras as ExtraStop[]).map((x) => ({
      id: `${x.kind}-${x.id}`,
      kind: x.kind,
      recordId: x.id,
      name: x.locationName,
      address: x.address,
      description: x.description,
      badge: x.badge,
      status: x.status || "scheduled",
      scheduled_time: x.scheduled_time,
      route_order: x.route_order ?? 9999,
    }));
    // Tiebreak on the raw record id (not the prefixed one) so this list numbers
    // stops exactly like the Route Dashboard and the map.
    return [...v, ...e].sort(
      (a, b) => a.route_order - b.route_order || String(a.recordId).localeCompare(String(b.recordId))
    );
  }, [todayVisits, extras]);

  const [orderedStops, setOrderedStops] = useState<UnifiedStop[]>([]);
  useEffect(() => {
    setOrderedStops(serverStops);
  }, [serverStops]);

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = orderedStops.findIndex((s) => s.id === active.id);
    const newIndex = orderedStops.findIndex((s) => s.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const next = arrayMove(orderedStops, oldIndex, newIndex);
    setOrderedStops(next);
    try {
      const results = await Promise.all(
        next.map((s, i) => {
          if (s.kind === "job") {
            // `.is("deleted_at", null)` so a stop left over in a stale tab
            // cannot write route_order back onto a job that is in the trash.
            return supabase.from("jobs").update({ route_order: i }).eq("id", s.recordId).eq("assigned_agent_id", user!.id).eq("scheduled_date", todayStr).is("deleted_at", null);
          }
          if (s.kind === "request") {
            return supabase.from("work_orders").update({ route_order: i }).eq("id", s.recordId).eq("assigned_to", user!.id).eq("scheduled_date", todayStr);
          }
          return supabase.from("visits").update({ route_order: i }).eq("id", s.recordId).eq("agent_id", user!.id).eq("scheduled_date", todayStr);
        }),
      );
      const failed = results.find((r: any) => r?.error);
      if (failed) throw (failed as any).error;
    } catch (e: any) {
      toast.error("Couldn't save new order", { description: e?.message || "Please try again." });
      invalidateWorkOrderRelated(queryClient);
    }
  };

  const hasToday = orderedStops.length > 0 || byDay[todayDay].length > 0;
  const todayDoneCount = orderedStops.filter((s) => s.status === "completed").length;
  const todayProgress =
    orderedStops.length > 0 ? Math.round((todayDoneCount / orderedStops.length) * 100) : 0;

  const buildDirectionsUrl = (addr: string) => getNavigationUrl(addr);
  const fullAddr = (l: VisitRow["locations"]) =>
    l ? [l.address, l.city, [l.state || "FL", l.zip].filter(Boolean).join(" "), "USA"].filter(Boolean).join(", ") : "";

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader title="My Routes" />
      <PullToRefresh
        onRefresh={async () => {
          // Refetch — each queryFn writes back to the offline cache, so this
          // updates the cache rather than bypassing it.
          await queryClient.invalidateQueries({ queryKey: ["my-routes-locations", user?.id] });
          await queryClient.invalidateQueries({ queryKey: ["my-routes-today-visits", user?.id, todayStr] });
          await queryClient.invalidateQueries({ queryKey: ["my-routes-today-extras", user?.id, todayStr] });
        }}
      >
      <div className="p-4 md:p-6 max-w-[1200px] mx-auto">
        <h1 className="hidden md:block text-2xl md:text-3xl font-bold tracking-tight mb-5">My Routes</h1>

        {/* Quick actions */}
        <div className="flex gap-2 mb-4">
          <Button
            onClick={() => navigate("/map")}
            className="flex-1 h-11 gap-2"
          >
            <MapIcon className="h-4 w-4" /> Open Map View
          </Button>
        </div>

        {/* A running clock has to be visible without scrolling to the job it
            belongs to, or a tech never notices they left it running. */}
        <ActiveJobClockBanner
          jobLabelFor={(jobId) => orderedStops.find((s) => s.kind === "job" && s.recordId === jobId)?.name}
        />

        {/* Today's progress */}
        {orderedStops.length > 0 && (
          <div className="mb-4 rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Today's progress
              </p>
              <p className="text-xs font-semibold text-foreground">
                {todayDoneCount}/{orderedStops.length} done · {todayProgress}%
              </p>
            </div>
            <div className="h-2 bg-muted rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${todayProgress}%` }}
              />
            </div>
          </div>
        )}

        <Tabs defaultValue="today" className="w-full">
          <TabsList className="grid w-full grid-cols-2 max-w-sm">
            <TabsTrigger value="today">Today</TabsTrigger>
            <TabsTrigger value="week">Full Week</TabsTrigger>
          </TabsList>

          {/* TODAY */}
          <TabsContent value="today" className="mt-5">
            {loading ? (
              <div className="py-16 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : !hasToday ? (
              <div className="rounded-xl border border-border bg-card p-10 text-center">
                <Calendar className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
                <p className="text-sm font-medium text-muted-foreground">No stops scheduled for today.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {orderedStops.length > 0 && (
                  <div>
                    <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Today's Stops ({orderedStops.length})
                      {fromCache && cachedAt && (
                        <span className="ml-2 text-[10px] font-medium normal-case tracking-normal text-[hsl(38,92%,40%)]">
                          · offline, cached {formatCachedAt(cachedAt)}
                        </span>
                      )}
                    </h2>
                    <p className="text-[11px] text-muted-foreground mb-2">
                      Press and hold the grip handle to drag a stop into a new order.
                    </p>
                    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                      <SortableContext items={orderedStops.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                        <div className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
                          {orderedStops.map((s, idx) => (
                            <SortableStopRow
                              key={s.id}
                              stop={s}
                              index={idx}
                              onOpen={() =>
                                navigate(
                                  s.kind === "visit"
                                    ? `/visit/${s.recordId}`
                                    : s.kind === "job"
                                    ? `/jobs/${s.recordId}`
                                    : `/requests/${s.recordId}`,
                                )
                              }
                              onNavigate={() => {
                                if (s.kind === "visit") markVisitNavigated(s.recordId);
                                openNavigation(s.address);
                              }}
                            />
                          ))}
                        </div>
                      </SortableContext>
                    </DndContext>
                  </div>
                )}

                {byDay[todayDay].length > 0 && (
                  <div>
                    <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Assigned for {DAY_LABELS[todayDay]} ({byDay[todayDay].length})
                    </h2>
                    <LocationList locations={byDay[todayDay]} onClick={(id) => navigate(`/location/${id}`)} />
                  </div>
                )}
              </div>
            )}
          </TabsContent>

          {/* WEEK */}
          <TabsContent value="week" className="mt-5">
            {loading ? (
              <div className="py-16 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : locations.length === 0 ? (
              <div className="rounded-xl border border-border bg-card p-10 text-center">
                <MapPin className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
                <p className="text-sm font-medium text-muted-foreground">No pools assigned to you yet.</p>
                <p className="text-xs text-muted-foreground mt-1">Ask an admin to assign you to a route.</p>
              </div>
            ) : (
              <div className="space-y-5">
                {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                  const list = byDay[day];
                  if (list.length === 0) return null;
                  return (
                    <div key={day}>
                      <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-2 flex items-center gap-2">
                        {DAY_LABELS[day]}
                        <span className="text-xs font-medium text-muted-foreground">({list.length})</span>
                        {day === todayDay && <span className="text-[10px] font-bold uppercase bg-primary/10 text-primary px-2 py-0.5 rounded-full">Today</span>}
                      </h2>
                      <LocationList locations={list} onClick={(id) => navigate(`/location/${id}`)} />
                    </div>
                  );
                })}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
      </PullToRefresh>
    </div>
  );
}

function LocationList({ locations, onClick }: { locations: Loc[]; onClick: (id: string) => void }) {
  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
      {locations.map((l) => (
        <button
          key={l.id}
          onClick={() => onClick(l.id)}
          className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 transition-colors"
        >
          <MapPin className="h-4 w-4 text-muted-foreground shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground truncate">
              {l.customers?.name || l.name}
            </p>
            <p className="text-xs text-muted-foreground truncate">
              {[l.address, l.city, l.state].filter(Boolean).join(", ")}
            </p>
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
        </button>
      ))}
    </div>
  );
}

function SortableStopRow({
  stop,
  index,
  onOpen,
  onNavigate,
}: {
  stop: UnifiedStop;
  index: number;
  onOpen: () => void;
  onNavigate: () => void;
}) {
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stop.id });
  const isDone = stop.status === "completed";
  // This screen shows TODAY's route only, so a stop counts as missed when it
  // is still scheduled/in-progress and today isn't the scheduled date — i.e.
  // the list was rendered from cache for a date that has passed.
  const isMissed = isMissedStop(stop.status, todayStr);
  const isInProg = stop.status === "in_progress";
  const Icon = stop.kind === "request" ? ClipboardList : stop.kind === "job" ? Wrench : null;
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("bg-card", isDragging && "opacity-70 shadow-lg z-10 relative")}
    >
    <div className="flex items-stretch">
      <button
        {...attributes}
        {...listeners}
        className="shrink-0 px-2 text-muted-foreground touch-none cursor-grab active:cursor-grabbing"
        aria-label="Reorder stop"
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <button
        onClick={onOpen}
        className="flex-1 flex items-center gap-3 pr-4 py-3 text-left hover:bg-muted/40 transition-colors min-w-0"
      >
        <span
          className={cn(
            "flex items-center justify-center h-7 w-7 rounded-full text-xs font-bold shrink-0 border-2",
            isDone
              ? "bg-[hsl(142,71%,38%)] text-white border-[hsl(142,71%,38%)]"
              : isInProg
              ? "bg-[hsl(38,92%,50%)] text-white border-[hsl(38,92%,50%)]"
              : isMissed
              ? "bg-destructive/10 text-destructive border-destructive/40"
              : "bg-card text-foreground border-border"
          )}
        >
          {isDone ? <CheckCircle2 className="h-4 w-4" /> : index + 1}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            {Icon && <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
            <p className={cn("text-sm font-semibold text-foreground truncate", isDone && "text-muted-foreground line-through")}>
              {stop.name}
            </p>
            {stop.badge && (
              <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
                {stop.badge}
              </span>
            )}
            {isInProg && (
              <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[hsl(38,92%,50%)/0.15] text-[hsl(38,92%,40%)] inline-flex items-center gap-1">
                <PlayCircle className="h-3 w-3" /> Now
              </span>
            )}
            {isMissed && (
              <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-destructive/10 text-destructive border border-destructive/30">
                Missed
              </span>
            )}
          </div>
          {stop.address && <p className="text-xs text-muted-foreground truncate">{stop.address}</p>}
          {stop.description && (
            <p className="text-xs text-foreground/70 mt-1 line-clamp-2">{stop.description}</p>
          )}
        </div>
        {stop.scheduled_time && (
          <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
            <Clock className="h-3 w-3" />{stop.scheduled_time.slice(0, 5)}
          </span>
        )}
      </button>
      {!isDone && stop.address && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onNavigate();
          }}
          className="shrink-0 px-3 border-l border-border text-primary inline-flex items-center justify-center active:bg-muted/40"
          aria-label="Get directions"
          title="Get directions"
        >
          <Navigation className="h-4 w-4" />
        </button>
      )}
    </div>
      {/* Repair time is tracked per JOB, so the clock lives on the job stop and
          nowhere else. Nested inside the row's own <button> would be invalid
          markup, hence its own line underneath. */}
      {stop.kind === "job" && !isDone && (
        <div className="px-4 pb-3 pl-11">
          <JobClockButton jobId={stop.recordId} />
        </div>
      )}
    </div>
  );
}
