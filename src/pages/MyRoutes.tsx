import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MapPin, Calendar, ChevronRight, Loader2, Clock, Wrench, ClipboardList, Map as MapIcon, CheckCircle2, PlayCircle, Navigation } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import { format } from "date-fns";
import { cacheGet, cacheSet, formatCachedAt } from "@/lib/offline-cache";
import { cacheLocationDetail, cacheVisitDetail } from "@/lib/offline-route-cache";
import PullToRefresh from "@/components/PullToRefresh";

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

interface VisitRow {
  id: string;
  scheduled_time: string | null;
  status: string;
  location_id: string;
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
}

export default function MyRoutes() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Tech's assigned active locations
  const { data: locations = [], isLoading: locsLoading } = useQuery({
    queryKey: ["my-routes-locations", user?.id],
    enabled: !!user,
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
          .select("id, scheduled_time, status, location_id, route_order, locations(name, address, city, state, zip, customers(name))")
          .eq("agent_id", user!.id)
          .eq("scheduled_date", todayStr)
          .order("route_order", { ascending: true })
      );
      if ((raced as any).__timeout || (raced as any).error) {
        const cached = cacheGet<VisitRow[]>(cacheName, { userId: user!.id });
        if (cached) return { rows: cached.data, fromCache: true, savedAt: cached.savedAt };
        return { rows: [], fromCache: false, savedAt: Date.now() };
      }
      const { data } = raced as { data: any };
      const rows = (data || []) as unknown as VisitRow[];
      rows.forEach(cacheVisitDetail);
      cacheSet(cacheName, rows, user!.id);
      return { rows, fromCache: false, savedAt: Date.now() };
    },
    retry: false,
  });
  const todayVisits = todayVisitsResult?.rows ?? [];
  const fromCache = todayVisitsResult?.fromCache ?? false;
  const cachedAt = todayVisitsResult?.savedAt;

  // Today's assigned jobs + requests (work orders) for this tech
  const { data: extras = [] } = useQuery({
    queryKey: ["my-routes-today-extras", user?.id, todayStr],
    enabled: !!user,
    queryFn: async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return [] as ExtraStop[];
      const [jobsRes, reqRes] = await Promise.all([
        supabase
          .from("jobs")
          .select("id, title, job_type, scheduled_time, status, locations(name, address, customers(name))")
          .eq("assigned_agent_id", user!.id)
          .eq("scheduled_date", todayStr)
          .in("status", ["pending", "scheduled", "in_progress", "completed"]),
        supabase
          .from("requests")
          .select("id, title, request_type, scheduled_time, status, locations(name, address, customers(name))")
          .eq("assigned_to", user!.id)
          .eq("scheduled_date", todayStr)
          .not("status", "eq", "archived"),
      ]);
      const jobs: ExtraStop[] = ((jobsRes.data as any[]) || []).map((j) => ({
        id: j.id,
        kind: "job",
        title: j.title,
        scheduled_time: j.scheduled_time,
        locationName: j.locations?.customers?.name || j.locations?.name || j.title || "Job",
        address: j.locations?.address || "",
        badge: j.job_type || "Job",
      }));
      const reqs: ExtraStop[] = ((reqRes.data as any[]) || []).map((r) => ({
        id: r.id,
        kind: "request",
        title: r.title,
        scheduled_time: r.scheduled_time,
        locationName: r.locations?.customers?.name || r.locations?.name || r.title || "Work Order",
        address: r.locations?.address || "",
        badge: r.request_type || "Work Order",
      }));
      return [...jobs, ...reqs];
    },
    retry: false,
  });

  const todayDay = new Date().getDay();

  // Group locations by day_of_week
  const byDay = useMemo(() => {
    const groups: Record<number, Loc[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
    locations.forEach((l) => {
      if (typeof l.day_of_week === "number" && groups[l.day_of_week]) groups[l.day_of_week].push(l);
    });
    return groups;
  }, [locations]);

  const loading = locsLoading || visitsLoading;
  const hasToday = todayVisits.length > 0 || extras.length > 0 || byDay[todayDay].length > 0;

  const todayDoneCount = todayVisits.filter((v) => v.status === "completed").length;
  const todayProgress =
    todayVisits.length > 0 ? Math.round((todayDoneCount / todayVisits.length) * 100) : 0;

  const buildDirectionsUrl = (addr: string) =>
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`;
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

        {/* Today's progress */}
        {todayVisits.length > 0 && (
          <div className="mb-4 rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Today's progress
              </p>
              <p className="text-xs font-semibold text-foreground">
                {todayDoneCount}/{todayVisits.length} done · {todayProgress}%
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
                {todayVisits.length > 0 && (
                  <div>
                    <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Scheduled Visits ({todayVisits.length})
                      {fromCache && cachedAt && (
                        <span className="ml-2 text-[10px] font-medium normal-case tracking-normal text-[hsl(38,92%,40%)]">
                          · offline, cached {formatCachedAt(cachedAt)}
                        </span>
                      )}
                    </h2>
                    <div className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
                      {todayVisits.map((v, idx) => {
                        const isDone = v.status === "completed";
                        const isInProg = v.status === "in_progress";
                        return (
                          <div key={v.id} className="flex items-stretch">
                            <button
                              onClick={() => navigate(`/visit/${v.id}`)}
                              className="flex-1 flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 transition-colors min-w-0"
                            >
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
                                {isDone ? <CheckCircle2 className="h-4 w-4" /> : idx + 1}
                              </span>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <p className={cn("text-sm font-semibold text-foreground truncate", isDone && "text-muted-foreground line-through")}>
                                    {v.locations?.customers?.name || v.locations?.name || "—"}
                                  </p>
                                  {isInProg && (
                                    <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[hsl(38,92%,50%)/0.15] text-[hsl(38,92%,40%)] inline-flex items-center gap-1">
                                      <PlayCircle className="h-3 w-3" /> Now
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-muted-foreground truncate">{v.locations?.address}</p>
                              </div>
                              {v.scheduled_time && (
                                <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3" />{v.scheduled_time.slice(0, 5)}
                                </span>
                              )}
                            </button>
                            {!isDone && v.locations?.address && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  window.open(buildDirectionsUrl(fullAddr(v.locations)), "_blank");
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
                      })}
                    </div>
                  </div>
                )}

                {extras.length > 0 && (
                  <div>
                    <h2 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Jobs & Work Orders ({extras.length})
                    </h2>
                    <div className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
                      {extras.map((e) => {
                        const Icon = e.kind === "request" ? ClipboardList : Wrench;
                        const path = e.kind === "request" ? `/requests/${e.id}` : `/jobs/${e.id}`;
                        return (
                          <button
                            key={`${e.kind}-${e.id}`}
                            onClick={() => navigate(path)}
                            className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 transition-colors"
                          >
                            <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <p className="text-sm font-semibold text-foreground truncate">
                                  {e.locationName}
                                </p>
                                <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
                                  {e.badge}
                                </span>
                              </div>
                              {e.address && (
                                <p className="text-xs text-muted-foreground truncate">{e.address}</p>
                              )}
                            </div>
                            {e.scheduled_time && (
                              <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />{e.scheduled_time.slice(0, 5)}
                              </span>
                            )}
                            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                          </button>
                        );
                      })}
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
