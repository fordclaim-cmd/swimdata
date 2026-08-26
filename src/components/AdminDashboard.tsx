/**
 * UNMOUNTED. Nothing imports this component — no route, no lazy import, no
 * test. HomeDashboard.tsx is the dashboard that actually ships.
 *
 * It is kept correct rather than left to rot, because the month-stat block
 * below was reading a calendar month of completed visits unpaged: 3462 rows in
 * the volume tenant, of which PostgREST hands back 1000. Whoever routes to this
 * screen would have inherited a "Route Stops Made" tile pinned at exactly 1000
 * with no error to explain it. That read is paged now.
 *
 * If this screen is not coming back, delete the file — that is the owner's
 * call, not a mechanical one.
 */
import { useEffect, useState, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { VISIT_STATUS_LABELS, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { format, startOfMonth, endOfMonth, subMonths } from "date-fns";
import { DEFAULT_COMPANY_NAME } from "@/lib/company";
import { useNavigate } from "react-router-dom";
import {
  Droplets, Users, MapPin, CheckCircle2, Clock, AlertCircle,
  ChevronRight, Loader2, TrendingUp, Calendar,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { FadeIn } from "@/components/FadeIn";

interface TechProfile {
  user_id: string;
  full_name: string;
  agent_type: string;
}

interface Visit {
  id: string;
  agent_id: string;
  property_id: string;
  status: string;
  visit_type: string;
  scheduled_time: string | null;
  route_order: number | null;
  locations: {
    name: string;
    address: string;
    city: string | null;
    customers: { name: string } | null;
  } | null;
}

interface MonthStats {
  customersServiced: number;
  locationsServiced: number;
  routeStopsMade: number;
  jobsCompleted: number;
}

export default function AdminDashboard() {
  const navigate = useNavigate();
  const today = new Date();
  const dateStr = format(today, "yyyy-MM-dd");

  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedTech, setExpandedTech] = useState<string | null>(null);
  const [thisMonthStats, setThisMonthStats] = useState<MonthStats>({ customersServiced: 0, locationsServiced: 0, routeStopsMade: 0, jobsCompleted: 0 });
  const [lastMonthStats, setLastMonthStats] = useState<MonthStats>({ customersServiced: 0, locationsServiced: 0, routeStopsMade: 0, jobsCompleted: 0 });
  const [poolCounts, setPoolCounts] = useState<{ monthly: number; nonMonthly: number } | null>(null);

  useEffect(() => {
    (async () => {
      const [monthly, nonMonthly] = await Promise.all([
        supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true),
        supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).or("monthly_service_client.is.null,monthly_service_client.eq.false"),
      ]);
      setPoolCounts({ monthly: monthly.count || 0, nonMonthly: nonMonthly.count || 0 });
    })();
  }, []);

  // Load monthly stats
  useEffect(() => {
    async function loadMonthStats(start: string, end: string): Promise<MonthStats> {
      // A month of completed visits is well past PostgREST's 1000-row ceiling —
      // August 2026 in the volume tenant holds 3462 — so the unpaged read here
      // capped "Route Stops Made" at a flat 1000 and shrank the distinct sets
      // behind it (1163 pools and 1076 clients were counted as whatever fit).
      // These are counts of distinct ids, which no head-count can answer, so the
      // rows have to be walked; scheduled_date repeats hundreds of times a day
      // and cannot order the pages, hence the primary key.
      const completedVisits = await paginateAll<any>((from, to) =>
        supabase
          .from("visits")
          .select("id, property_id, locations(customer_id)")
          .eq("status", "completed")
          .gte("scheduled_date", start)
          .lte("scheduled_date", end)
          .order("id")
          .range(from, to),
      ).catch((e) => {
        console.error(e);
        return [] as any[];
      });

      const vArr = completedVisits || [];
      const uniqueCustomers = new Set(vArr.map((v: any) => v.locations?.customer_id).filter(Boolean));
      const uniqueLocations = new Set(vArr.map((v: any) => v.property_id));

      // Count completed jobs in the period
      const { count: jobsCount } = await supabase
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .eq("status", "complete")
        .gte("completed_at", start)
        .lte("completed_at", end + "T23:59:59");

      return {
        customersServiced: uniqueCustomers.size,
        locationsServiced: uniqueLocations.size,
        routeStopsMade: vArr.length,
        jobsCompleted: jobsCount || 0,
      };
    }

    const thisStart = format(startOfMonth(today), "yyyy-MM-dd");
    const thisEnd = format(endOfMonth(today), "yyyy-MM-dd");
    const lastMonth = subMonths(today, 1);
    const lastStart = format(startOfMonth(lastMonth), "yyyy-MM-dd");
    const lastEnd = format(endOfMonth(lastMonth), "yyyy-MM-dd");

    Promise.all([loadMonthStats(thisStart, thisEnd), loadMonthStats(lastStart, lastEnd)]).then(([curr, prev]) => {
      setThisMonthStats(curr);
      setLastMonthStats(prev);
    });
  }, []);

  useEffect(() => {
    async function load() {
      const [techRes, visitRes] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name, agent_type").order("full_name"),
        supabase
          .from("visits")
          .select("id, agent_id, property_id, status, visit_type, scheduled_time, route_order, locations(name, address, city, customers(name))")
          .eq("scheduled_date", dateStr)
          .order("route_order", { ascending: true }),
      ]);
      setTechs(techRes.data || []);
      setVisits(visitRes.data || []);
      setLoading(false);
    }
    load();
  }, [dateStr]);

  // Realtime
  useEffect(() => {
    const channel = supabase
      .channel("admin-dash-visits")
      .on("postgres_changes", { event: "*", schema: "public", table: "visits", filter: `scheduled_date=eq.${dateStr}` }, () => {
        supabase
          .from("visits")
          .select("id, agent_id, property_id, status, visit_type, scheduled_time, route_order, locations(name, address, city, customers(name))")
          .eq("scheduled_date", dateStr)
          .order("route_order", { ascending: true })
          .then(({ data }) => setVisits(data || []));
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [dateStr]);

  const techStats = useMemo(() => {
    return techs.map((tech) => {
      const techVisits = visits.filter((v) => v.agent_id === tech.user_id);
      const completed = techVisits.filter((v) => v.status === "completed").length;
      const inProgress = techVisits.filter((v) => v.status === "in_progress").length;
      const scheduled = techVisits.filter((v) => v.status === "scheduled").length;
      const total = techVisits.length;
      const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
      return { ...tech, visits: techVisits, completed, inProgress, scheduled, total, pct };
    }).filter((t) => t.total > 0).sort((a, b) => b.total - a.total);
  }, [techs, visits]);

  const unassignedTechs = techs.filter((t) => !techStats.find((ts) => ts.user_id === t.user_id));

  // Global stats
  const totalVisits = visits.length;
  const totalCompleted = visits.filter((v) => v.status === "completed").length;
  const totalInProgress = visits.filter((v) => v.status === "in_progress").length;
  const totalScheduled = visits.filter((v) => v.status === "scheduled").length;
  const globalPct = totalVisits > 0 ? Math.round((totalCompleted / totalVisits) * 100) : 0;

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const statusIcon = (status: string) => {
    if (status === "completed") return <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />;
    if (status === "in_progress") return <Loader2 className="h-3.5 w-3.5 text-yellow-500 animate-spin" />;
    return <Clock className="h-3.5 w-3.5 text-muted-foreground" />;
  };

  const thisMonthLabel = format(today, "MMMM yyyy");
  const lastMonthLabel = format(subMonths(today, 1), "MMMM yyyy");

  return (
    <div className="min-h-screen pb-20">
      {/* Monthly Stats Cards */}
      <div className="px-4 pt-6 pb-4">
        <div className="mx-auto max-w-4xl">
          <div className="flex items-center justify-between mb-4">
            <h1 className="text-xl font-bold text-foreground">Dashboard</h1>
          </div>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <button
              onClick={() => navigate("/pools?status=monthly")}
              className="rounded-xl border border-border bg-card p-5 text-left transition-shadow hover:shadow-lg"
            >
              <div className="flex items-center gap-2 mb-2">
                <Droplets className="h-4 w-4 text-primary" />
                <p className="text-xs font-medium text-muted-foreground">Active Monthly Pools</p>
              </div>
              <p className="text-3xl font-extrabold text-card-foreground">{poolCounts?.monthly ?? "—"}</p>
            </button>
            <button
              onClick={() => navigate("/pools?status=non_monthly")}
              className="rounded-xl border border-border bg-card p-5 text-left transition-shadow hover:shadow-lg"
            >
              <div className="flex items-center gap-2 mb-2">
                <Droplets className="h-4 w-4 text-accent" />
                <p className="text-xs font-medium text-muted-foreground">Non-Monthly Pools</p>
              </div>
              <p className="text-3xl font-extrabold text-card-foreground">{poolCounts?.nonMonthly ?? "—"}</p>
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* This Month */}
            <FadeIn delay={0.05} className="rounded-xl border border-border bg-card p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-card-foreground">{thisMonthLabel}</h2>
                <Badge className="bg-green-500 text-white hover:bg-green-500 border-0 text-xs font-semibold">This Month</Badge>
              </div>
              <div className="grid grid-cols-4 gap-4">
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{thisMonthStats.customersServiced}</p>
                  <p className="text-xs text-muted-foreground mt-1">customers serviced</p>
                </div>
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{thisMonthStats.locationsServiced}</p>
                  <p className="text-xs text-muted-foreground mt-1">locations serviced</p>
                </div>
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{thisMonthStats.routeStopsMade}</p>
                  <p className="text-xs text-muted-foreground mt-1">route stops made</p>
                </div>
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{thisMonthStats.jobsCompleted}</p>
                  <p className="text-xs text-muted-foreground mt-1">jobs completed</p>
                </div>
              </div>
            </FadeIn>

            {/* Last Month */}
            <FadeIn delay={0.12} className="rounded-xl border border-border bg-card p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-card-foreground">{lastMonthLabel}</h2>
                <Badge className="bg-orange-500 text-white hover:bg-orange-500 border-0 text-xs font-semibold">Last Month</Badge>
              </div>
              <div className="grid grid-cols-4 gap-4">
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{lastMonthStats.customersServiced}</p>
                  <p className="text-xs text-muted-foreground mt-1">customers serviced</p>
                </div>
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{lastMonthStats.locationsServiced}</p>
                  <p className="text-xs text-muted-foreground mt-1">locations serviced</p>
                </div>
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{lastMonthStats.routeStopsMade}</p>
                  <p className="text-xs text-muted-foreground mt-1">route stops made</p>
                </div>
                <div>
                  <p className="text-2xl font-bold text-card-foreground">{lastMonthStats.jobsCompleted}</p>
                  <p className="text-xs text-muted-foreground mt-1">jobs completed</p>
                </div>
              </div>
            </FadeIn>
          </div>
        </div>
      </div>

      {/* Header */}
      <div className="pool-gradient px-4 pb-8 pt-8">
        <div className="mx-auto max-w-2xl">
          <div className="flex items-center gap-2 text-primary-foreground/80">
            <Droplets className="h-5 w-5" />
            <span className="text-sm font-medium">{DEFAULT_COMPANY_NAME}</span>
          </div>
          <h1 className="mt-3 text-2xl font-bold text-primary-foreground">
            Fleet Overview
          </h1>
          <p className="mt-1 text-sm text-primary-foreground/80">
            {format(today, "EEEE, MMMM d, yyyy")}
          </p>

          {/* Global Stats */}
          <div className="mt-5 grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-primary-foreground/15 p-3 backdrop-blur-sm text-center">
              <p className="text-2xl font-bold text-primary-foreground">{totalVisits}</p>
              <p className="text-xs text-primary-foreground/70">Total Stops</p>
            </div>
            <div className="rounded-xl bg-primary-foreground/15 p-3 backdrop-blur-sm text-center">
              <p className="text-2xl font-bold text-primary-foreground">{totalCompleted}</p>
              <p className="text-xs text-primary-foreground/70">Completed</p>
            </div>
            <div className="rounded-xl bg-primary-foreground/15 p-3 backdrop-blur-sm text-center">
              <p className="text-2xl font-bold text-primary-foreground">{globalPct}%</p>
              <p className="text-xs text-primary-foreground/70">Progress</p>
            </div>
          </div>

          {/* Global progress bar */}
          <div className="mt-4 rounded-xl bg-primary-foreground/15 p-4 backdrop-blur-sm">
            <div className="flex items-center justify-between text-sm text-primary-foreground mb-2">
              <span className="flex items-center gap-1.5">
                <TrendingUp className="h-4 w-4" /> Daily Progress
              </span>
              <span className="font-semibold">{totalCompleted}/{totalVisits}</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-primary-foreground/20">
              <div
                className="h-full rounded-full bg-primary-foreground transition-all duration-500"
                style={{ width: `${globalPct}%` }}
              />
            </div>
            <div className="mt-2 flex gap-4 text-xs text-primary-foreground/70">
              {totalInProgress > 0 && <span>🟡 {totalInProgress} in progress</span>}
              {totalScheduled > 0 && <span>🔵 {totalScheduled} scheduled</span>}
            </div>
          </div>
        </div>
      </div>

      {/* Tech Routes Breakdown */}
      <div className="mx-auto max-w-2xl px-4 -mt-2">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <Users className="h-4 w-4 text-primary" /> Routes by Technician
          </h2>
          <Button size="sm" variant="outline" onClick={() => navigate("/routes")}>
            <Calendar className="mr-1 h-3.5 w-3.5" /> Full Dashboard
          </Button>
        </div>

        <div className="space-y-3">
          {techStats.map((tech) => {
            const isExpanded = expandedTech === tech.user_id;

            return (
              <div key={tech.user_id} className="rounded-xl border border-border bg-card card-shadow overflow-hidden">
                {/* Tech Header */}
                <button
                  onClick={() => setExpandedTech(isExpanded ? null : tech.user_id)}
                  className="w-full p-4 text-left hover:bg-muted/30 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary text-sm font-bold">
                      {tech.full_name.split(" ").map((n) => n[0]).join("").slice(0, 2)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-card-foreground truncate">{tech.full_name || "Unnamed"}</p>
                        <Badge variant="secondary" className="text-[10px] shrink-0">
                          {AGENT_TYPE_LABELS[tech.agent_type] || tech.agent_type}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-3 mt-1">
                        <span className="text-xs text-muted-foreground">{tech.total} stops</span>
                        <span className="text-xs text-green-600 font-medium">{tech.completed} done</span>
                        {tech.inProgress > 0 && (
                          <span className="text-xs text-yellow-600">{tech.inProgress} active</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right">
                        <p className="text-lg font-bold text-card-foreground">{tech.pct}%</p>
                      </div>
                      <ChevronRight className={`h-4 w-4 text-muted-foreground transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${tech.pct}%`,
                          background: tech.pct === 100
                            ? "hsl(var(--success))"
                            : tech.pct > 50
                              ? "hsl(var(--primary))"
                              : "hsl(var(--warning))",
                        }}
                      />
                    </div>
                  </div>
                </button>

                {/* Expanded Stop List */}
                {isExpanded && (
                  <div className="border-t border-border bg-muted/20 px-4 py-3 space-y-2">
                    {tech.visits.map((visit, i) => (
                      <div
                        key={visit.id}
                        onClick={() => navigate(`/visit/${visit.id}`)}
                        className="flex items-center gap-3 rounded-lg bg-card p-2.5 border border-border/50 cursor-pointer hover:border-primary/30 transition-colors"
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                          {i + 1}
                        </span>
                        {statusIcon(visit.status)}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-card-foreground truncate">
                            {visit.locations?.name}
                          </p>
                          <p className="text-xs text-muted-foreground truncate">
                            {visit.locations?.customers?.name} • {visit.locations?.address}
                            {visit.locations?.city && `, ${visit.locations.city}`}
                          </p>
                        </div>
                        {visit.scheduled_time && (
                          <span className="text-xs text-muted-foreground shrink-0">
                            {visit.scheduled_time.slice(0, 5)}
                          </span>
                        )}
                      </div>
                    ))}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="w-full mt-1 text-primary"
                      onClick={() => navigate("/routes")}
                    >
                      Manage Route <ChevronRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}

          {techStats.length === 0 && (
            <div className="text-center py-12">
              <AlertCircle className="mx-auto h-10 w-10 text-muted-foreground/40" />
              <p className="mt-3 text-muted-foreground">No visits scheduled for today</p>
              <Button variant="outline" className="mt-4" onClick={() => navigate("/routes")}>
                Go to Route Dashboard
              </Button>
            </div>
          )}

          {/* Idle techs */}
          {unassignedTechs.length > 0 && (
            <div className="rounded-xl border border-dashed border-border bg-muted/30 p-4">
              <p className="text-xs font-semibold text-muted-foreground mb-2">
                No stops today ({unassignedTechs.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {unassignedTechs.map((t) => (
                  <span key={t.user_id} className="inline-flex items-center gap-1.5 rounded-full bg-card border border-border px-3 py-1 text-xs text-muted-foreground">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[10px] font-bold">
                      {t.full_name.split(" ").map((n) => n[0]).join("").slice(0, 2)}
                    </span>
                    {t.full_name || "Unnamed"}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
