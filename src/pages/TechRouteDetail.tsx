import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { format, addDays, parseISO, isToday } from "date-fns";
import { VISIT_STATUS_LABELS, VISIT_TYPE_LABELS } from "@/lib/pool-data";
import { Plus, CalendarDays, CheckCircle2, Zap, ChevronRight, ChevronLeft, GripVertical } from "lucide-react";
import { getNavigationUrl } from "@/lib/pool-data";
import { geocodeAddress } from "@/lib/geocode";
import MobileHeader from "@/components/MobileHeader";
import RouteStopRow from "@/components/route/RouteStopRow";
import OptimizeRouteSheet, { OptimizeStop } from "@/components/route/OptimizeRouteSheet";
import PullToRefresh from "@/components/PullToRefresh";
import { cn } from "@/lib/utils";
import { cacheGet, cacheSet, formatCachedAt } from "@/lib/offline-cache";
import { cacheVisitDetail } from "@/lib/offline-route-cache";
import { persistRouteOrder, type RouteStopOrder } from "@/lib/route-order";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  MeasuringStrategy,
  DragOverlay,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

const ROUTE_CACHE_VERSION = "v6";

const pointerFirstCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  return pointerCollisions.length > 0 ? pointerCollisions : closestCenter(args);
};

interface VisitRow {
  id: string;
  agent_id: string;
  property_id: string;
  scheduled_date: string;
  scheduled_time: string | null;
  status: string;
  visit_type: string;
  route_order: number | null;
  started_at: string | null;
  completed_at: string | null;
  job_id: string | null;
  gps_verified: boolean | null;
  locations: {
    id: string;
    name: string;
    address: string;
    city: string | null;
    state?: string | null;
    zip?: string | null;
    lat?: number | null;
    lng?: number | null;
    gate_code?: string | null;
    notes?: string | null;
    customers: { name: string } | null;
  } | null;
}

interface RouteStop {
  id: string;
  locationName: string;
  address: string;
  status: string;
  locationId: string;
  routeOrder: number;
  startedAt: string | null;
  completedAt: string | null;
  scheduledTime: string | null;
  isJob: boolean;
  isRequest?: boolean;
  requestType?: string;
  /** Work orders only: their own title + description, shown under the client name. */
  title?: string | null;
  description?: string | null;
  jobType?: string;
  visitType?: string;
  jobId?: string;
  gpsVerified?: boolean | null;
  lat?: number | null;
  lng?: number | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  gate_code?: string | null;
  notes?: string | null;
}

export default function TechRouteDetail() {
  const { techId, date } = useParams<{ techId: string; date: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, isAdmin, isManager } = useAuth();
  const canReorder = isAdmin || isManager || (!!user && user.id === techId);
  const [stops, setStops] = useState<RouteStop[]>([]);
  const [techName, setTechName] = useState("");
  const [loading, setLoading] = useState(true);
  const [optimizeOpen, setOptimizeOpen] = useState(false);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const lastOverIdRef = useRef<string | null>(null);
  const isReorderingRef = useRef(false);

  const loadStops = useCallback(async () => {
    if (!techId || !date || !user) return;
    const requestId = ++requestSeq.current;
    const cacheName = `tech-route-${ROUTE_CACHE_VERSION}-${techId}-${date}`;

    // 1. Render cache immediately if available (no spinner)
    const cached = cacheGet<{ techName: string; stops: RouteStop[] }>(cacheName, { userId: techId, ttlMs: 5 * 60 * 1000 });
    if (cached) {
      setTechName(cached.data.techName);
      setStops(cached.data.stops);
      setCachedAt(cached.savedAt);
      setLoading(false);
    } else {
      setLoading(true);
    }

    // 2. If offline, don't even try the network — keep cache (or empty state)
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setLoading(false);
      return;
    }

    // 3. Race network against a hard timeout so the UI can never hang
    const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 6000));

    let profileRes: any, visitsRes: any, jobsRes: any, requestsRes: any;
    try {
      const fetchAll = Promise.all([
        supabase.from("profiles").select("full_name").eq("user_id", techId).maybeSingle(),
        supabase
          .from("visits")
          .select("*, locations(*, customers(*))")
          .eq("agent_id", techId)
          .eq("scheduled_date", date)
          .order("route_order", { ascending: true }),
        supabase
          .from("jobs")
          .select("*, locations(id, name, address, city, state, zip, lat, lng, gate_code, notes, customers(name))")
          .eq("assigned_agent_id", techId)
          .eq("scheduled_date", date)
          .in("status", ["pending", "scheduled", "in_progress", "completed"]),
        // Cast: requests.route_order exists in the schema but not yet in the generated types.
        (supabase.from("requests") as any)
          .select("id, title, request_type, status, scheduled_date, scheduled_time, property_id, description, route_order, locations(id, name, address, city, state, zip, lat, lng, gate_code, notes, customers(name))")
          .eq("assigned_to", techId)
          .eq("scheduled_date", date)
          .not("status", "eq", "archived"),
      ]);
      const raced = await Promise.race([fetchAll, timeout]);
      if (requestId !== requestSeq.current) return;
      if (raced === "timeout") {
        // Keep cached view; just stop loading
        setLoading(false);
        return;
      }
      [profileRes, visitsRes, jobsRes, requestsRes] = raced as any;
    } catch {
      profileRes = visitsRes = jobsRes = requestsRes = null;
    }

    if (!visitsRes || visitsRes.error) {
      // Cache already rendered above if it existed
      console.error("Route stops failed to load", visitsRes?.error);
      setLoading(false);
      return;
    }

    if (profileRes?.error) console.warn("Route technician name failed to load", profileRes.error);
    if (jobsRes?.error) console.warn("Route work orders failed to load", jobsRes.error);
    if (requestsRes?.error) console.warn("Route requests failed to load", requestsRes.error);

    const resolvedTechName = profileRes?.data?.full_name || cached?.data.techName || "Technician";
    setTechName(resolvedTechName);
    setCachedAt(null);
    (visitsRes.data || []).forEach(cacheVisitDetail);

    const visitStops: RouteStop[] = ((visitsRes.data || []) as unknown as VisitRow[]).map((v) => ({
      id: v.id,
      locationName: (v.locations as any)?.customers?.name || v.locations?.name || "Unknown",
      address: v.locations?.address || "",
      status: v.status,
      locationId: v.property_id,
      routeOrder: v.route_order ?? 999,
      startedAt: v.started_at,
      completedAt: v.completed_at,
      scheduledTime: v.scheduled_time,
      isJob: false,
      visitType: v.visit_type,
      jobId: v.job_id ?? undefined,
      gpsVerified: v.gps_verified,
      lat: v.locations?.lat ?? null,
      lng: v.locations?.lng ?? null,
      city: v.locations?.city ?? null,
      state: v.locations?.state ?? null,
      zip: v.locations?.zip ?? null,
      gate_code: v.locations?.gate_code ?? null,
      notes: v.locations?.notes ?? null,
    }));

    const jobStops: RouteStop[] = (jobsRes?.error ? [] : jobsRes?.data || []).map((j: any) => ({
      id: j.id,
      locationName: j.locations?.customers?.name || j.locations?.name || j.title,
      address: j.locations?.address || "",
      status: j.status,
      locationId: j.property_id || "",
      // Jobs now carry a real route_order — only unordered ones sink to the bottom.
      routeOrder: j.route_order ?? 9999,
      startedAt: null,
      completedAt: j.completed_at,
      scheduledTime: j.scheduled_time,
      isJob: true,
      jobType: VISIT_TYPE_LABELS[j.job_type] || j.job_type,
      title: j.title ?? null,
      description: j.description || j.notes || null,
      lat: j.locations?.lat ?? null,
      lng: j.locations?.lng ?? null,
      city: j.locations?.city ?? null,
      state: j.locations?.state ?? null,
      zip: j.locations?.zip ?? null,
      gate_code: j.locations?.gate_code ?? null,
      notes: j.locations?.notes ?? null,
    }));

    const requestStops: RouteStop[] = (requestsRes?.error ? [] : requestsRes?.data || []).map((r: any) => ({
      id: r.id,
      locationName: r.locations?.customers?.name || r.locations?.name || r.title || "Work Order",
      address: r.locations?.address || "",
      status: r.status,
      locationId: r.property_id || "",
      routeOrder: r.route_order ?? 9998,
      startedAt: null,
      completedAt: null,
      scheduledTime: r.scheduled_time,
      isJob: false,
      isRequest: true,
      requestType: r.request_type,
      title: r.title ?? null,
      description: r.description || null,
      lat: r.locations?.lat ?? null,
      lng: r.locations?.lng ?? null,
      city: r.locations?.city ?? null,
      state: r.locations?.state ?? null,
      zip: r.locations?.zip ?? null,
      gate_code: r.locations?.gate_code ?? null,
      notes: r.locations?.notes ?? null,
    }));

    const allStops = [...visitStops, ...jobStops, ...requestStops].sort((a, b) => a.routeOrder - b.routeOrder);
    setStops(allStops);
    cacheSet(cacheName, { techName: resolvedTechName, stops: allStops }, techId);
    setLoading(false);
  }, [techId, date, user]);

  useEffect(() => { loadStops(); }, [loadStops]);

  // Realtime
  useEffect(() => {
    if (!date) return;
    const channel = supabase
      .channel("tech-route-visits")
      .on("postgres_changes", { event: "*", schema: "public", table: "visits", filter: `scheduled_date=eq.${date}` }, () => { if (!isReorderingRef.current) loadStops(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "jobs" }, () => { if (!isReorderingRef.current) loadStops(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "requests" }, () => { if (!isReorderingRef.current) loadStops(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [date, loadStops]);

  const completed = stops.filter(v => v.status === "completed").length;
  const total = stops.length;
  const pct = total > 0 ? (completed / total) * 100 : 0;

  const formattedDate = date ? format(new Date(date + "T12:00:00"), "EEE, MMMM d, yyyy") : "";
  const offlineHint = cachedAt ? `${formattedDate} · offline, cached ${formatCachedAt(cachedAt)}` : formattedDate;

  const POOL_MINUTES = 20;
  const fmtTime = (d: Date) => format(d, "h:mma").toLowerCase();
  const parseScheduled = (t: string | null): Date | null => {
    if (!t || !date) return null;
    return new Date(`${date}T${t.length === 5 ? t + ":00" : t}`);
  };

  // Walk through stops to compute estimated arrival times based on actuals + 20m/stop
  const stopTimes = (() => {
    const out: { primary?: string; secondary?: string; isEstimate: boolean }[] = [];
    let cursor: Date | null = null;
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const startedAt = s.startedAt ? new Date(s.startedAt) : null;
      const completedAt = s.completedAt ? new Date(s.completedAt) : null;
      const scheduled = parseScheduled(s.scheduledTime);

      // Determine arrival
      const arrival = startedAt || (i === 0 ? (scheduled || cursor) : cursor) || scheduled;
      // Determine end (for next cursor)
      const end = completedAt || (arrival ? new Date(arrival.getTime() + POOL_MINUTES * 60000) : null);
      cursor = end;

      if (s.status === "completed" && startedAt && completedAt) {
        const mins = Math.max(1, Math.round((completedAt.getTime() - startedAt.getTime()) / 60000));
        out.push({ primary: fmtTime(startedAt), secondary: `(${mins}m)`, isEstimate: false });
      } else if (s.status === "in_progress" && startedAt) {
        out.push({ primary: fmtTime(startedAt), secondary: "in progress", isEstimate: false });
      } else if (arrival) {
        out.push({ primary: `est ${fmtTime(arrival)}`, isEstimate: true });
      } else {
        out.push({ isEstimate: true });
      }
    }
    return out;
  })();

  const allComplete = completed === total && total > 0;

  // Next stop = first non-completed visit (skip jobs for directions target)
  const nextStop = stops.find((s) => s.status !== "completed");

  // Jobs and requests are part of the same ordered route, so they're optimizable too.
  const optimizeStops: OptimizeStop[] = stops
    .map((s, i) => ({
      id: s.id,
      index: i + 1,
      locationName: s.locationName,
      address: s.address,
      status: s.status,
    }));

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 140, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const persistOrder = async (newStops: RouteStop[]) => {
    isReorderingRef.current = true;
    const cacheName = `tech-route-${ROUTE_CACHE_VERSION}-${techId}-${date}`;
    cacheSet(cacheName, { techName, stops: newStops }, techId);
    // One ordered list across visits, jobs and requests — the shared helper owns
    // the fan-out and the push down to the assignment's future visits.
    const orders: RouteStopOrder[] = newStops.map((s, i) => ({
      kind: s.isRequest ? "request" : s.isJob ? "job" : "visit",
      id: s.id,
      order: i,
    }));
    try {
      const result = await persistRouteOrder(orders, { agentId: techId, date });
      if (!result.ok) {
        toast({ title: "Couldn't save new order", description: result.error?.message, variant: "destructive" });
        loadStops();
      }
    } catch (error: any) {
      toast({ title: "Couldn't save new order", description: error?.message || "Please try again.", variant: "destructive" });
      loadStops();
    } finally {
      window.setTimeout(() => { isReorderingRef.current = false; }, 750);
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(String(event.active.id));
    lastOverIdRef.current = null;
  };

  const handleDragOver = (event: DragOverEvent) => {
    if (event.over?.id) lastOverIdRef.current = String(event.over.id);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = event;
    const activeStopId = String(active.id);
    const overStopId = over?.id ? String(over.id) : lastOverIdRef.current;
    lastOverIdRef.current = null;
    if (!overStopId || activeStopId === overStopId) return;
    const oldIndex = stops.findIndex((s) => s.id === activeStopId);
    const newIndex = stops.findIndex((s) => s.id === overStopId);
    if (oldIndex < 0 || newIndex < 0) return;
    // Completed stops are locked in place — they can't be dragged, and other
    // stops can't be moved into the completed range.
    const firstIncompleteIndex = stops.findIndex((s) => s.status !== "completed");
    const lockedUntil = firstIncompleteIndex === -1 ? stops.length : firstIncompleteIndex;
    if (stops[oldIndex].status === "completed") {
      toast({ title: "Completed stops can't be moved" });
      return;
    }
    if (newIndex < lockedUntil) {
      toast({ title: "Can't move a stop above completed ones" });
      return;
    }
    const next = arrayMove(stops, oldIndex, newIndex).map((s, i) => ({ ...s, routeOrder: i }));
    setStops(next);
    persistOrder(next);
  };

  function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
    const R = 3959;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.asin(Math.sqrt(a));
  }

  const handleOptimize = async ({ startId, endId, includeFinished }: { startId: string; endId: string; includeFinished: boolean }) => {
    const allStops = stops;
    const pool = includeFinished ? allStops : allStops.filter((s) => s.status !== "completed" || s.id === startId || s.id === endId);
    if (pool.length < 2) {
      toast({ title: "Not enough stops to optimize" });
      return;
    }

    // Geocode any missing lat/lng
    const needGeo = pool.filter((s) => (!s.lat || !s.lng) && s.address);
    if (needGeo.length > 0) {
      toast({ title: `Geocoding ${needGeo.length} stop${needGeo.length === 1 ? "" : "s"}…` });
      await Promise.all(
        needGeo.map(async (s) => {
          const query = [s.address, s.city, [s.state || "FL", s.zip].filter(Boolean).join(" "), "USA"].filter(Boolean).join(", ");
          const geo = await geocodeAddress(query);
          if (geo?.lat && geo?.lng) {
            s.lat = geo.lat;
            s.lng = geo.lng;
            await supabase.from("locations").update({ lat: geo.lat, lng: geo.lng }).eq("id", s.locationId);
          }
        })
      );
    }

    const located = pool.filter((s) => s.lat && s.lng);
    if (located.length < 2) {
      toast({ title: "Couldn't geocode enough stops", description: "Check addresses and try again.", variant: "destructive" });
      return;
    }

    const start = located.find((s) => s.id === startId) || located[0];
    const end = located.find((s) => s.id === endId && s.id !== start.id);
    const middle = located.filter((s) => s.id !== start.id && s.id !== end?.id);

    // Nearest-neighbor from start through middle
    const remaining = [...middle];
    const ordered: RouteStop[] = [start];
    while (remaining.length > 0) {
      const last = ordered[ordered.length - 1];
      let nearestIdx = 0;
      let nearestDist = Infinity;
      remaining.forEach((v, i) => {
        const d = haversine(last.lat!, last.lng!, v.lat!, v.lng!);
        if (d < nearestDist) { nearestDist = d; nearestIdx = i; }
      });
      ordered.push(remaining.splice(nearestIdx, 1)[0]);
    }
    if (end) ordered.push(end);

    // Stops not in pool keep their relative order at the end
    const handled = new Set(ordered.map((s) => s.id));
    const trailing = allStops.filter((s) => !handled.has(s.id));
    const finalOrder = [...ordered, ...trailing];

    const result = await persistRouteOrder(
      finalOrder.map((s, i) => ({
        kind: s.isRequest ? "request" : s.isJob ? "job" : "visit",
        id: s.id,
        order: i,
      })) as RouteStopOrder[],
      { agentId: techId, date },
    );
    if (!result.ok) {
      toast({ title: "Couldn't save the optimized order", description: result.error?.message, variant: "destructive" });
      loadStops();
      return;
    }

    toast({ title: "Route optimized", description: `${ordered.length} stops reordered` });
    loadStops();
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={techName}
        subtitle={offlineHint}
        showBack
        rightActions={
          <button className="text-primary-foreground/80 p-1.5 rounded-lg hover:bg-white/10 transition-colors">
            <CalendarDays className="h-5 w-5" />
          </button>
        }
      />

      <PullToRefresh onRefresh={loadStops}>
      {/* Date Navigator */}
      <div className="bg-card border-b border-border px-4 py-2.5 flex items-center justify-between gap-2">
        <button
          onClick={() => techId && date && navigate(`/route/${techId}/${format(addDays(parseISO(date), -1), "yyyy-MM-dd")}`)}
          className="h-9 w-9 flex items-center justify-center rounded-lg hover:bg-muted transition-colors"
          aria-label="Previous day"
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={2.5} />
        </button>
        <div className="flex-1 text-center">
          <div className="text-sm font-bold text-foreground">
            {date ? format(parseISO(date), "EEEE, MMM d, yyyy") : ""}
          </div>
          {date && isToday(parseISO(date)) && (
            <div className="text-[10px] uppercase tracking-wider text-primary font-semibold">Today</div>
          )}
        </div>
        <button
          onClick={() => techId && date && navigate(`/route/${techId}/${format(addDays(parseISO(date), 1), "yyyy-MM-dd")}`)}
          className="h-9 w-9 flex items-center justify-center rounded-lg hover:bg-muted transition-colors"
          aria-label="Next day"
        >
          <ChevronRight className="h-5 w-5" strokeWidth={2.5} />
        </button>
      </div>

      {/* Progress Summary */}
      <div className="bg-card border-b border-border px-4 py-4 flex items-center gap-4 shadow-sm">
        <div className="relative h-16 w-16 shrink-0">
          <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36">
            <circle cx="18" cy="18" r="15" fill="none" strokeWidth="2.5" className="stroke-muted" />
            <circle
              cx="18" cy="18" r="15" fill="none" strokeWidth="2.5"
              className={cn(allComplete ? "stroke-[hsl(152,58%,40%)]" : "stroke-primary", "transition-all duration-700")}
              strokeDasharray={`${pct} ${100 - pct}`}
              strokeLinecap="round"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className={cn("text-sm font-extrabold leading-none", allComplete ? "text-[hsl(var(--success))]" : "text-primary")}>{completed}/{total}</span>
            <span className="text-[8px] uppercase tracking-wider text-muted-foreground font-semibold mt-0.5">stops</span>
          </div>
        </div>

        <div className="flex-1">
          <div className="h-2.5 rounded-full bg-muted overflow-hidden">
            <div
              className={cn("h-full rounded-full transition-all duration-700 ease-out", allComplete ? "bg-[hsl(var(--success))]" : "pool-gradient")}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex justify-between text-[11px] text-muted-foreground mt-2 font-medium">
            <span>{stops[0]?.startedAt ? format(new Date(stops[0].startedAt), "h:mm a").toLowerCase() : "—"}</span>
            <span>{stops[stops.length - 1]?.completedAt ? format(new Date(stops[stops.length - 1].completedAt), "h:mm a").toLowerCase() : "—"}</span>
          </div>
        </div>
      </div>

      {/* Stop List */}
      <div className="bg-card rounded-b-2xl overflow-hidden pb-[calc(8rem+env(safe-area-inset-bottom))]">
        {loading ? (
          <div className="py-16 flex flex-col items-center gap-3">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary" />
            <p className="text-sm text-muted-foreground">Loading route...</p>
          </div>
        ) : stops.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-medium text-muted-foreground">No stops scheduled</p>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={pointerFirstCollisionDetection}
            modifiers={[restrictToVerticalAxis]}
            measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragCancel={() => { setActiveId(null); lastOverIdRef.current = null; }}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={stops.map((s) => s.id)} strategy={verticalListSortingStrategy}>
              {stops.map((s, i) => (
                <SortableStopRow
                  key={s.id}
                  stop={s}
                  index={i}
                  primaryTime={stopTimes[i]?.primary}
                  secondaryTime={stopTimes[i]?.secondary}
                  isEstimate={stopTimes[i]?.isEstimate}
                  canReorder={canReorder}
                />
              ))}
            </SortableContext>
            {createPortal(
              <DragOverlay dropAnimation={null} zIndex={100}>
                {activeId ? (() => {
                const idx = stops.findIndex((s) => s.id === activeId);
                if (idx < 0) return null;
                const s = stops[idx];
                return (
                  <div className="bg-card shadow-2xl ring-2 ring-primary/40 rounded-lg overflow-hidden opacity-95">
                    <RouteStopRow
                      index={idx + 1}
                      locationName={s.locationName}
                      address={s.address}
                      primaryTime={stopTimes[idx]?.primary}
                      secondaryTime={stopTimes[idx]?.secondary}
                      isEstimate={stopTimes[idx]?.isEstimate}
                      status={s.status}
                      visitId={s.id}
                      locationId={s.locationId}
                      isJob={s.isJob}
                      isRequest={s.isRequest}
                      requestType={s.requestType}
                      jobType={s.jobType}
                      visitType={s.visitType}
                      jobId={s.jobId}
                      gpsVerified={s.gpsVerified}
                      gate_code={s.gate_code}
                      notes={s.notes}
                    />
                  </div>
                );
                })() : null}
              </DragOverlay>,
              document.body,
            )}
          </DndContext>
        )}
      </div>
      </PullToRefresh>

      {/* Bottom completion bar */}
      {allComplete && (
        <div className="fixed bottom-[calc(3.75rem+env(safe-area-inset-bottom))] left-0 right-0 bg-[hsl(var(--success))] p-3 flex items-center justify-center gap-2 md:bottom-0 shadow-lg">
          <CheckCircle2 className="h-5 w-5 text-white" />
          <span className="text-white text-sm font-bold">Route Complete!</span>
        </div>
      )}

      {/* Next-stop / Optimize action bar (hidden when route complete) */}
      {!allComplete && nextStop && (
        <div
          className="fixed left-0 right-0 z-40 bg-primary text-primary-foreground flex items-stretch shadow-lg md:bottom-0"
          style={{ bottom: "calc(4.25rem + env(safe-area-inset-bottom))" }}
        >
          <a
            href={getNavigationUrl(nextStop.address)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 min-w-0 px-4 py-3 flex items-center gap-2 active:bg-white/10 transition-colors"
          >
            <div className="flex-1 min-w-0 text-center">
              <div className="flex items-center justify-center gap-1.5 font-bold text-[15px] leading-tight">
                <span className="truncate">Directions to {nextStop.locationName}</span>
                <ChevronRight className="h-4 w-4 shrink-0" />
              </div>
              {nextStop.address && (
                <div className="text-[11px] text-primary-foreground/80 truncate">{nextStop.address}</div>
              )}
            </div>
          </a>
          <button
            type="button"
            onClick={() => setOptimizeOpen(true)}
            className="px-4 flex items-center justify-center border-l border-white/15 active:bg-white/10 transition-colors"
            aria-label="Optimize route"
          >
            <Zap className="h-5 w-5" fill="currentColor" />
          </button>
        </div>
      )}

      <OptimizeRouteSheet
        open={optimizeOpen}
        onOpenChange={setOptimizeOpen}
        techName={techName}
        dateLabel={formattedDate}
        completed={completed}
        total={total}
        stops={optimizeStops}
        onOptimize={handleOptimize}
      />
    </div>
  );
}

function SortableStopRow({
  stop,
  index,
  primaryTime,
  secondaryTime,
  isEstimate,
  canReorder,
}: {
  stop: RouteStop;
  index: number;
  primaryTime?: string;
  secondaryTime?: string;
  isEstimate?: boolean;
  canReorder: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: stop.id,
    disabled: !canReorder || stop.status === "completed",
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0 : 1,
    zIndex: isDragging ? 50 : undefined,
    position: "relative" as const,
  };
  // RouteStopRow's headline is the client name; a work order also needs its title
  // and description, so we own that extra line here and move the row divider up.
  const workOrderDetail = (stop.isJob || stop.isRequest)
    ? [stop.title, stop.description].filter(Boolean).join(" · ")
    : "";
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        isDragging && "bg-card shadow-lg",
        workOrderDetail && "border-b border-border [&>div]:border-b-0",
      )}
    >
       <RouteStopRow
          index={index + 1}
          locationName={stop.locationName}
          address={stop.address}
          primaryTime={primaryTime}
          secondaryTime={secondaryTime}
          isEstimate={isEstimate}
          status={stop.status}
          visitId={stop.id}
          locationId={stop.locationId}
          isJob={stop.isJob}
          isRequest={stop.isRequest}
          requestType={stop.requestType}
          jobType={stop.jobType}
          visitType={stop.visitType}
          jobId={stop.jobId}
          gpsVerified={stop.gpsVerified}
          gate_code={stop.gate_code}
          notes={stop.notes}
          dragHandleProps={canReorder && stop.status !== "completed" ? { ...attributes, ...listeners } : undefined}
        />
      {workOrderDetail && (
        <p className="pl-14 pr-3 pb-2.5 -mt-2 text-xs text-muted-foreground truncate">{workOrderDetail}</p>
      )}
    </div>
  );
}