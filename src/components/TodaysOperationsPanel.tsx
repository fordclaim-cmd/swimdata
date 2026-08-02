import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { format } from "date-fns";
import { CheckCircle2, ChevronRight, ChevronDown, Loader2 } from "lucide-react";

type Stop = {
  id: string;
  /** Which module the stop came from — drives navigation + the Type column. */
  kind: "visit" | "job" | "request";
  agent_id: string | null;
  status: string;
  visit_type: string | null;
  scheduled_time: string | null;
  route_order: number | null;
  customerName: string | null;
  locationLabel: string | null;
  typeLabel: string;
};

type Tech = { user_id: string; full_name: string };

const ROUTE_TYPES = new Set([
  "weekly_maintenance",
  "biweekly_maintenance",
  "triweekly_maintenance",
]);

function fmtTime(t: string | null): string {
  if (!t) return "—";
  // t like "07:32:00"
  const [hh, mm] = t.split(":");
  let h = parseInt(hh, 10);
  const ampm = h >= 12 ? "pm" : "am";
  h = h % 12 || 12;
  return `${h}:${mm} ${ampm}`;
}

function addMinutes(base: string | null, minutes: number): string | null {
  if (!base) return null;
  const [hh, mm] = base.split(":").map((n) => parseInt(n, 10));
  const d = new Date();
  d.setHours(hh, mm + minutes, 0, 0);
  const h24 = d.getHours();
  const m = d.getMinutes().toString().padStart(2, "0");
  const ampm = h24 >= 12 ? "pm" : "am";
  const h = h24 % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

interface TodaysOperationsPanelProps {
  /** Day to show. Defaults to today. */
  date?: Date;
}

export default function TodaysOperationsPanel({ date }: TodaysOperationsPanelProps = {}) {
  const navigate = useNavigate();
  const today = date ?? new Date();
  const dateStr = format(today, "yyyy-MM-dd");

  const [techs, setTechs] = useState<Tech[]>([]);
  const [visits, setVisits] = useState<Stop[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [tRes, vRes, jRes, rRes] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name").order("full_name"),
        supabase
          .from("visits")
          .select(
            "id, agent_id, status, visit_type, scheduled_time, route_order, locations(name, address, customers(name))"
          )
          .eq("scheduled_date", dateStr)
          .not("status", "eq", "cancelled")
          .order("route_order", { ascending: true }),
        supabase
          .from("jobs")
          .select(
            "id, assigned_agent_id, status, scheduled_time, title, customers(name), locations(name, address)"
          )
          .eq("scheduled_date", dateStr)
          .not("status", "eq", "cancelled"),
        // request_status has no 'cancelled' value — archived is the closed state.
        supabase
          .from("requests")
          .select(
            "id, assigned_to, status, scheduled_time, title, customers(name), locations(name, address)"
          )
          .eq("scheduled_date", dateStr)
          .not("status", "eq", "archived"),
      ]);
      if (cancelled) return;
      setTechs((tRes.data || []) as Tech[]);

      const visitStops: Stop[] = ((vRes.data || []) as any[]).map((v) => ({
        id: v.id,
        kind: "visit",
        agent_id: v.agent_id,
        status: v.status,
        visit_type: v.visit_type,
        scheduled_time: v.scheduled_time,
        route_order: v.route_order,
        customerName: v.locations?.customers?.name ?? null,
        locationLabel: v.locations?.address || v.locations?.name || null,
        typeLabel: ROUTE_TYPES.has(v.visit_type || "") ? "Route" : "Visit",
      }));
      const jobStops: Stop[] = ((jRes.data || []) as any[]).map((j) => ({
        id: j.id,
        kind: "job",
        agent_id: j.assigned_agent_id,
        status: j.status,
        visit_type: null,
        scheduled_time: j.scheduled_time ?? null,
        route_order: null,
        customerName: j.customers?.name ?? null,
        locationLabel: j.locations?.address || j.locations?.name || j.title || null,
        typeLabel: "Job",
      }));
      const requestStops: Stop[] = ((rRes.data || []) as any[]).map((r) => ({
        id: r.id,
        kind: "request",
        agent_id: r.assigned_to,
        status: r.status,
        visit_type: null,
        scheduled_time: r.scheduled_time ?? null,
        route_order: null,
        customerName: r.customers?.name ?? null,
        locationLabel: r.locations?.address || r.locations?.name || r.title || null,
        typeLabel: "Work order",
      }));

      setVisits([...visitStops, ...jobStops, ...requestStops]);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [dateStr]);

  const byTech = useMemo(() => {
    const groups = new Map<string, Stop[]>();
    for (const v of visits) {
      if (!v.agent_id) continue;
      if (!groups.has(v.agent_id)) groups.set(v.agent_id, []);
      groups.get(v.agent_id)!.push(v);
    }
    const techName = new Map(techs.map((t) => [t.user_id, t.full_name || "Unnamed"]));
    return Array.from(groups.entries())
      .map(([id, vs]) => {
        vs.sort((a, b) => {
          // Route stops first (in route order), then jobs/work orders by time.
          const ao = a.route_order ?? Number.MAX_SAFE_INTEGER;
          const bo = b.route_order ?? Number.MAX_SAFE_INTEGER;
          if (ao !== bo) return ao - bo;
          return (a.scheduled_time || "").localeCompare(b.scheduled_time || "");
        });
        const routeStops = vs.filter((v) => v.kind === "visit" && ROUTE_TYPES.has(v.visit_type || ""));
        const workOrders = vs.filter((v) => !(v.kind === "visit" && ROUTE_TYPES.has(v.visit_type || "")));
        const completed = vs.filter((v) => v.status === "completed").length;
        const total = vs.length;
        const firstTime = vs.find((v) => v.scheduled_time)?.scheduled_time || null;
        const estEnd = addMinutes(firstTime, total * 25);
        return {
          user_id: id,
          name: techName.get(id) || "Unnamed",
          visits: vs,
          routeStops: routeStops.length,
          workOrders: workOrders.length,
          completed,
          total,
          firstTime,
          estEnd,
        };
      })
      .filter((t) => t.total > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [visits, techs]);

  const totalStops = visits.length;
  const isRouteStop = (v: Stop) => v.kind === "visit" && ROUTE_TYPES.has(v.visit_type || "");
  const totalRoute = visits.filter(isRouteStop).length;
  const totalWork = totalStops - totalRoute;
  const completedTotal = visits.filter((v) => v.status === "completed").length;
  const completedRoute = visits.filter((v) => v.status === "completed" && isRouteStop(v)).length;
  const completedWork = completedTotal - completedRoute;

  return (
    <div className="rounded-2xl glass-panel overflow-hidden">
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <h2 className="text-base font-bold text-foreground">Today's operations</h2>
            <span className="text-xs text-muted-foreground">{format(today, "EEEE, MMMM d, yyyy")}</span>
          </div>
        </div>
        <button
          onClick={() => navigate("/schedule")}
          className="text-xs font-semibold text-primary hover:underline shrink-0"
        >
          Manage today's schedule
        </button>
      </div>

      {/* Summary strip */}
      <div className="mx-4 mb-3 rounded-xl bg-muted/50 border border-border px-4 py-3 grid grid-cols-3 gap-3">
        <div>
          <p className="text-[11px] text-muted-foreground">Total stops</p>
          <p className="text-xl font-extrabold text-foreground tabular-nums">
            {completedTotal}/{totalStops}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Route stops</p>
          <p className="text-xl font-extrabold text-foreground tabular-nums">
            {completedRoute}/{totalRoute}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Work orders</p>
          <p className="text-xl font-extrabold text-foreground tabular-nums">
            {completedWork}/{totalWork}
          </p>
        </div>
      </div>

      {/* Tech list */}
      <div className="px-3 pb-3 space-y-2">
        {loading && (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        )}
        {!loading && byTech.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-6">
            No stops scheduled today
          </p>
        )}
        {byTech.map((tech) => {
          const isOpen = expanded === tech.user_id;
          const pct = tech.total > 0 ? (tech.completed / tech.total) * 100 : 0;
          return (
            <div
              key={tech.user_id}
              className="rounded-xl border border-border bg-card overflow-hidden"
            >
              <button
                onClick={() => setExpanded(isOpen ? null : tech.user_id)}
                className="w-full px-3 py-2.5 flex items-center gap-3 text-left hover:bg-muted/40 transition-colors"
              >
                {isOpen ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                )}
                <p className="text-sm font-bold text-foreground flex-1 min-w-0 truncate">
                  {tech.name}
                </p>
                <div className="flex items-center gap-1.5 text-xs text-[hsl(var(--success))] shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span className="font-semibold">{fmtTime(tech.firstTime)}</span>
                </div>
                <div className="hidden sm:block w-32 h-1.5 rounded-full bg-muted overflow-hidden shrink-0">
                  <div
                    className="h-full bg-[hsl(var(--success))] transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="text-xs text-muted-foreground tabular-nums shrink-0 w-12 text-right">
                  {tech.completed}/{tech.total}
                </span>
                <span className="text-xs text-muted-foreground shrink-0 w-20 text-right">
                  {tech.estEnd ? `est ${tech.estEnd}` : "No estimate"}
                </span>
              </button>

              {isOpen && (
                <div className="border-t border-border bg-muted/20 px-3 py-3">
                  <div className="grid grid-cols-[80px_1fr_1.2fr_100px] gap-3 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider pb-2 border-b border-border/60 mb-2">
                    <span>Est time</span>
                    <span>Customer</span>
                    <span>Service location</span>
                    <span className="text-right">Type</span>
                  </div>
                  <div className="space-y-1">
                    {tech.visits.map((v, i) => {
                      return (
                        <button
                          key={v.id}
                          onClick={() =>
                            navigate(
                              v.kind === "visit"
                                ? `/visit/${v.id}`
                                : v.kind === "job"
                                ? `/jobs/${v.id}`
                                : `/requests/${v.id}`
                            )
                          }
                          className="w-full grid grid-cols-[80px_1fr_1.2fr_100px] gap-3 items-center py-1.5 px-1 rounded-md hover:bg-card text-left transition-colors"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                                v.status === "completed"
                                  ? "bg-[hsl(var(--success))]/15 text-[hsl(var(--success))]"
                                  : i === 0
                                  ? "bg-primary/15 text-primary"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {v.status === "completed" ? "✓" : i + 1}
                            </span>
                            <span className="text-xs font-semibold text-foreground tabular-nums">
                              {fmtTime(v.scheduled_time)}
                            </span>
                          </div>
                          <span className="text-xs text-foreground truncate">
                            {v.customerName || "—"}
                          </span>
                          <span className="text-xs text-muted-foreground truncate">
                            {v.locationLabel || "—"}
                          </span>
                          <span className="text-[10px] text-right text-muted-foreground truncate">
                            {v.typeLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}