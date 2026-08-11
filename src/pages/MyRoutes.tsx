import { useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MapPin, Calendar, ChevronRight, Loader2, Clock, Wrench, ClipboardList, Map as MapIcon, CheckCircle2, PlayCircle, Navigation, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import { format } from "date-fns";
import { cacheGet, cacheSet, formatCachedAt } from "@/lib/offline-cache";
import { cacheLocationDetail, cacheVisitDetail } from "@/lib/offline-route-cache";
import PullToRefresh from "@/components/PullToRefresh";
import { persistRouteOrder, type RouteStopKind, type RouteStopOrder } from "@/lib/route-order";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  MeasuringStrategy,
  type DragEndEvent,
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

// Race any Supabase call against a hard timeout so the UI never hangs offline.
function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}

const DAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface Loc {
  id: string;
  name: string;
  address: string;
  city: string | null;
  state: string | null;
  day_of_week: number;
  customers: { name: string } | null;
}

/** One row of the tech's day, whatever table it came from. */
interface TodayStop {
  /** dnd id — unique across the three tables. */
  key: string;
  kind: RouteStopKind;
  id: string;
  routeOrder: number;
  status: string;
  scheduledTime: string | null;
  name: string;
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  /** Work orders only. */
  badge: string | null;
  detail: string | null;
}

export default function MyRoutes() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const stopsKey = useMemo(() => ["my-routes-today-stops", user?.id, todayStr], [user?.id, todayStr]);
  // Our own reorder writes echo back through realtime; don't re-read mid-write.
  const isReorderingRef = useRef(false);

  // Tech's assigned active locations
  const { data: locations = [], isLoading: locsLoading } = useQuery({
    queryKey: ["my-routes-locations", user?.id],
    enabled: !!user,
    staleTime: 0,
    queryFn: async () => {
      // Offline-first: skip the network entirely if no connection
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const cached = cacheGet<Loc[]>("my-routes-locations", { userId: user!.id });
        return cached?.data ?? [];
      }
      const raced = await raceTimeout(
        supabase
          .from("locations")
          .select("id, name, address, city, state, day_of_week, customers(name)")
          .eq("active", true)
          .eq("assigned_agent_id", user!.id)
          .order("address")
      );
      if ((raced as any).__timeout || (raced as any).error) {
        const cached = cacheGet<Loc[]>("my-routes-locations", { userId: user!.id });
        return cached?.data ?? [];
      }
      const { data } = raced as { data: any };
      const rows = (data || []) as unknown as Loc[];
      rows.forEach((loc) => cacheLocationDetail(loc));
      cacheSet("my-routes-locations", rows, user!.id);
      return rows;
    },
    retry: false,
  });

  // Today's stops for this tech — visits, jobs and requests in one ordered list.
  const { data: todayResult, isLoading: stopsLoading } = useQuery({
    queryKey: stopsKey,
    enabled: !!user,
    // The dispatcher reorders this route from the desktop dashboard; a stale
    // window would show the tech the old order.
    staleTime: 0,
    queryFn: async () => {
      const cacheName = `my-routes-today-stops-${todayStr}`;
      const readCache = () => {
        const cached = cacheGet<TodayStop[]>(cacheName, { userId: user!.id });
        if (cached) return { rows: cached.data, fromCache: true, savedAt: cached.savedAt };
        return { rows: [] as TodayStop[], fromCache: false, savedAt: Date.now() };
      };
      if (typeof navigator !== "undefined" && !navigator.onLine) return readCache();

      const [visitsRaced, jobsRaced, reqRaced] = await Promise.all([
        raceTimeout(
          supabase
            .from("visits")
            .select("id, scheduled_time, status, property_id, route_order, locations(name, address, city, state, zip, customers(name))")
            .eq("agent_id", user!.id)
            .eq("scheduled_date", todayStr)
            .order("route_order", { ascending: true })
        ),
        // Cast: jobs/requests carry route_order in the schema but not yet in the generated types.
        raceTimeout(
          (supabase.from("jobs") as any)
            .select("id, title, job_type, description, scheduled_time, status, route_order, locations(name, address, city, state, zip, customers(name))")
            .eq("assigned_agent_id", user!.id)
            .eq("scheduled_date", todayStr)
            .in("status", ["pending", "scheduled", "in_progress", "completed"])
        ),
        raceTimeout(
          (supabase.from("requests") as any)
            .select("id, title, request_type, description, scheduled_time, status, route_order, locations(name, address, city, state, zip, customers(name))")
            .eq("assigned_to", user!.id)
            .eq("scheduled_date", todayStr)
            .not("status", "eq", "archived")
        ),
      ]);

      // Visits are the backbone of the day — without them, fall back to cache.
      if ((visitsRaced as any).__timeout || (visitsRaced as any).error) return readCache();

      const visitRows = ((visitsRaced as any).data || []) as any[];
      visitRows.forEach(cacheVisitDetail);
      const jobRows = (jobsRaced as any).__timeout || (jobsRaced as any).error ? [] : ((jobsRaced as any).data || []);
      const reqRows = (reqRaced as any).__timeout || (reqRaced as any).error ? [] : ((reqRaced as any).data || []);

      const visitStops: TodayStop[] = visitRows.map((v: any) => ({
        key: `visit-${v.id}`,
        kind: "visit",
        id: v.id,
        routeOrder: v.route_order ?? 9999,
        status: v.status,
        scheduledTime: v.scheduled_time,
        name: v.locations?.customers?.name || v.locations?.name || "—",
        address: v.locations?.address || "",
        city: v.locations?.city ?? null,
        state: v.locations?.state ?? null,
        zip: v.locations?.zip ?? null,
        badge: null,
        detail: null,
      }));

      const jobStops: TodayStop[] = jobRows.map((j: any) => ({
        key: `job-${j.id}`,
        kind: "job",
        id: j.id,
        routeOrder: j.route_order ?? 9999,
        status: j.status === "pending" ? "scheduled" : j.status,
        scheduledTime: j.scheduled_time,
        name: j.locations?.customers?.name || j.locations?.name || j.title || "Job",
        address: j.locations?.address || "",
        city: j.locations?.city ?? null,
        state: j.locations?.state ?? null,
        zip: j.locations?.zip ?? null,
        badge: j.job_type || "Job",
        detail: [j.title, j.description].filter(Boolean).join(" · ") || null,
      }));

      const reqStops: TodayStop[] = reqRows.map((r: any) => ({
        key: `request-${r.id}`,
        kind: "request",
        id: r.id,
        routeOrder: r.route_order ?? 9998,
        status: r.status === "new" ? "scheduled" : r.status,
        scheduledTime: r.scheduled_time,
        name: r.locations?.customers?.name || r.locations?.name || r.title || "Work Order",
        address: r.locations?.address || "",
        city: r.locations?.city ?? null,
        state: r.locations?.state ?? null,
        zip: r.locations?.zip ?? null,
        badge: r.request_type || "Work Order",
        detail: [r.title, r.description].filter(Boolean).join(" · ") || null,
      }));

      const rows = [...visitStops, ...jobStops, ...reqStops].sort((a, b) => a.routeOrder - b.routeOrder);
      cacheSet(cacheName, rows, user!.id);
      return { rows, fromCache: false, savedAt: Date.now() };
    },
    retry: false,
  });

  const todayStops = useMemo(() => todayResult?.rows ?? [], [todayResult]);
  const fromCache = todayResult?.fromCache ?? false;
  const cachedAt = todayResult?.savedAt;

  // A dispatcher's change on the desktop dashboard has to land here immediately.
  useEffect(() => {
    if (!user) return;
    const mine = (payload: any, column: string) =>
      (payload?.new as any)?.[column] === user.id || (payload?.old as any)?.[column] === user.id;
    const refresh = () => {
      if (isReorderingRef.current) return;
      queryClient.invalidateQueries({ queryKey: stopsKey });
    };
    const channel = supabase
      .channel(`my-routes-${user.id}-${todayStr}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "visits", filter: `scheduled_date=eq.${todayStr}` }, (p) => {
        // postgres_changes takes a single filter, so scope to the tech here.
        if (mine(p, "agent_id")) refresh();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "jobs", filter: `scheduled_date=eq.${todayStr}` }, (p) => {
        if (mine(p, "assigned_agent_id")) refresh();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "requests", filter: `scheduled_date=eq.${todayStr}` }, (p) => {
        if (mine(p, "assigned_to")) refresh();
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [user, todayStr, queryClient, stopsKey]);

  const todayDay = new Date().getDay();

  // Group locations by day_of_week
  const byDay = useMemo(() => {
    const groups: Record<number, Loc[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
    locations.forEach((l) => {
      if (typeof l.day_of_week === "number" && groups[l.day_of_week]) groups[l.day_of_week].push(l);
    });
    return groups;
  }, [locations]);

  const loading = locsLoading || stopsLoading;
  const hasToday = todayStops.length > 0 || byDay[todayDay].length > 0;

  const todayDoneCount = todayStops.filter((s) => s.status === "completed").length;
  const todayProgress =
    todayStops.length > 0 ? Math.round((todayDoneCount / todayStops.length) * 100) : 0;

  const buildDirectionsUrl = (addr: string) =>
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`;
  const fullAddr = (s: TodayStop) =>
    [s.address, s.city, [s.state || "FL", s.zip].filter(Boolean).join(" "), "USA"].filter(Boolean).join(", ");

  const openStop = (s: TodayStop) => {
    if (s.kind === "job") return navigate(`/jobs/${s.id}`);
    if (s.kind === "request") return navigate(`/requests/${s.id}`);
    return navigate(`/visit/${s.id}`);
  };

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 140, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || !user) return;
    const oldIndex = todayStops.findIndex((s) => s.key === active.id);
    const newIndex = todayStops.findIndex((s) => s.key === over.id);
    if (oldIndex < 0 || newIndex < 0) return;

    // Completed stops are locked in place — same invariant as the desktop dashboard.
    const firstIncompleteIndex = todayStops.findIndex((s) => s.status !== "completed");
    const lockedUntil = firstIncompleteIndex === -1 ? todayStops.length : firstIncompleteIndex;
    if (todayStops[oldIndex].status === "completed") {
      toast({ title: "Completed stops can't be moved" });
      return;
    }
    if (newIndex < lockedUntil) {
      toast({ title: "Can't move a stop above completed ones" });
      return;
    }

    const next = arrayMove(todayStops, oldIndex, newIndex).map((s, i) => ({ ...s, routeOrder: i }));
    queryClient.setQueryData(stopsKey, (prev: any) => ({ ...(prev ?? {}), rows: next, fromCache: false }));
    cacheSet(`my-routes-today-stops-${todayStr}`, next, user.id);

    isReorderingRef.current = true;
    try {
      const orders: RouteStopOrder[] = next.map((s, i) => ({ kind: s.kind, id: s.id, order: i }));
      const result = await persistRouteOrder(orders, { agentId: user.id, date: todayStr });
      if (!result.ok) {
        toast({ title: "Couldn't save new order", description: result.error?.message, variant: "destructive" });
        queryClient.invalidateQueries({ queryKey: stopsKey });
      }
    } finally {
      window.setTimeout(() => { isReorderingRef.current = false; }, 750);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader title="My Routes" />
      <PullToRefresh
        onRefresh={async () => {
          // Refetch — each queryFn writes back to the offline cache, so this
          // updates the cache rather than bypassing it.
          await queryClient.invalidateQueries({ queryKey: ["my-routes-locations", user?.id] });
          await queryClient.invalidateQueries({ queryKey: stopsKey });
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

        {/* Today's progress */}
        {todayStops.length > 0 && (
          <div className="mb-4 rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Today's progress
              </p>
              <p className="text-xs font-semibold text-foreground">
                {todayDoneCount}/{todayStops.length} done · {todayProgress}%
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
                {todayStops.length > 0 && (
                  <div>
                    <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Today's Route ({todayStops.length})
                      {fromCache && cachedAt && (
                        <span className="ml-2 text-[10px] font-medium normal-case tracking-normal text-[hsl(38,92%,40%)]">
                          · offline, cached {formatCachedAt(cachedAt)}
                        </span>
                      )}
                    </h2>
                    <div className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        modifiers={[restrictToVerticalAxis]}
                        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
                        onDragEnd={handleDragEnd}
                      >
                        <SortableContext items={todayStops.map((s) => s.key)} strategy={verticalListSortingStrategy}>
                          {todayStops.map((s, idx) => (
                            <SortableStopRow
                              key={s.key}
                              stop={s}
                              index={idx}
                              onOpen={openStop}
                              onDirections={(stop) => window.open(buildDirectionsUrl(fullAddr(stop)), "_blank")}
                            />
                          ))}
                        </SortableContext>
                      </DndContext>
                    </div>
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

function SortableStopRow({
  stop,
  index,
  onOpen,
  onDirections,
}: {
  stop: TodayStop;
  index: number;
  onOpen: (stop: TodayStop) => void;
  onDirections: (stop: TodayStop) => void;
}) {
  const isDone = stop.status === "completed";
  const isInProg = stop.status === "in_progress";
  const isWorkOrder = stop.kind !== "visit";
  const KindIcon = stop.kind === "request" ? ClipboardList : Wrench;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: stop.key,
    disabled: isDone,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : undefined,
    position: "relative" as const,
  };

  return (
    <div ref={setNodeRef} style={style} className={cn("flex items-stretch bg-card", isDragging && "shadow-lg ring-1 ring-primary/30")}>
      {/* Number badge doubles as the drag handle so a plain tap still opens the stop. */}
      <div
        {...(isDone ? {} : { ...attributes, ...listeners })}
        className={cn(
          "shrink-0 pl-4 pr-1 flex items-center gap-1",
          !isDone && "touch-none cursor-grab active:cursor-grabbing select-none"
        )}
      >
        {!isDone && <GripVertical className="h-3.5 w-3.5 text-muted-foreground/40" strokeWidth={2.5} />}
        <span
          className={cn(
            "flex items-center justify-center h-7 w-7 rounded-full text-xs font-bold shrink-0 border-2",
            isDone
              ? "bg-[hsl(142,71%,38%)] text-white border-[hsl(142,71%,38%)]"
              : isInProg
              ? "bg-[hsl(38,92%,50%)] text-white border-[hsl(38,92%,50%)]"
              : "bg-card text-foreground border-border"
          )}
        >
          {isDone ? <CheckCircle2 className="h-4 w-4" /> : index + 1}
        </span>
      </div>

      <button
        onClick={() => onOpen(stop)}
        className="flex-1 flex items-center gap-3 pl-2 pr-4 py-3 text-left hover:bg-muted/40 transition-colors min-w-0"
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            {isWorkOrder && <KindIcon className="h-4 w-4 text-muted-foreground shrink-0" />}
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
          </div>
          {stop.detail && <p className="text-xs text-muted-foreground truncate">{stop.detail}</p>}
          {stop.address && <p className="text-xs text-muted-foreground truncate">{stop.address}</p>}
        </div>
        {stop.scheduledTime && (
          <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
            <Clock className="h-3 w-3" />{stop.scheduledTime.slice(0, 5)}
          </span>
        )}
      </button>
      {!isDone && stop.address && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDirections(stop);
          }}
          className="shrink-0 px-3 border-l border-border text-primary inline-flex items-center justify-center active:bg-muted/40"
          aria-label="Get directions"
          title="Get directions"
        >
          <Navigation className="h-4 w-4" />
        </button>
      )}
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
