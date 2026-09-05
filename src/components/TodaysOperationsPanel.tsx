import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { format, isToday as isTodayFn } from "date-fns";
import { CheckCircle2, ChevronRight, ChevronDown, RotateCcw, ImageOff } from "lucide-react";
import { useTechNames } from "@/hooks/useTechNames";
import { Skeleton } from "@/components/ui/skeleton";

type Stop = {
  id: string;
  /** Which module the stop came from — drives navigation + the Type column. */
  kind: "visit" | "job" | "request";
  agent_id: string | null;
  status: string;
  visit_type: string | null;
  scheduled_time: string | null;
  route_order: number | null;
  created_at: string | null;
  created_by: string | null;
  /** Actual day-start signals — route visits only. */
  navigated_at?: string | null;
  started_at?: string | null;
  /** Fallback day-start signal for jobs / work orders (activity stamp). */
  activity_at?: string | null;
  customerName: string | null;
  locationLabel: string | null;
  typeLabel: string;
};

// Fallback route positions must match the Route Dashboard / mobile route views
// (and public.v_route_map_stops) so every screen numbers stops identically.
const JOB_ORDER_FALLBACK = 9999;
const REQUEST_ORDER_FALLBACK = 9998;

/**
 * Minutes a stop is assumed to take until the tech's own pace says otherwise.
 * Used for the very first estimate of the day and for the per-stop "est" times
 * before anyone has checked in.
 */
const DEFAULT_STOP_MINUTES = 25;
/** A measured pace outside this band is a data problem, not a fast tech. */
const MIN_STOP_MINUTES = 6;
const MAX_STOP_MINUTES = 90;

/** PostgREST puts the id list in the URL; keep each `in()` comfortably short. */
const PHOTO_ID_CHUNK = 150;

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

function fmtStamp(iso: string | null): string {
  if (!iso) return "Not started";
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase();
}

function stampToMinutes(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

function minutesToClock(mins: number): string {
  const h24 = Math.floor(mins / 60) % 24;
  const m = String(Math.round(mins % 60)).padStart(2, "0");
  const ampm = h24 >= 12 ? "pm" : "am";
  const h = h24 % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

/**
 * Where the day should end, from what has actually happened so far.
 *
 * The old estimate was `start + total × 25 min`, fixed at the moment the tech
 * checked in for the first time. On a 501-stop seeded day that came out as
 * "est 4:05 am", and on a real day it never moved: a tech running an hour
 * behind at noon still showed the 8 am forecast. This one re-reads the day
 * each render.
 *
 *   nothing started      no estimate
 *   everything done      the last stamp, labelled done
 *   two or more done     the tech's own pace over the remaining stops,
 *                        counted from now or the last stamp, whichever is later
 *   one done             the default pace over the remaining stops, from now
 *
 * A forecast that falls past midnight says so instead of wrapping to a
 * plausible-looking morning hour.
 */
function forecastEnd(args: {
  startedAt: string | null;
  lastStampAt: string | null;
  completed: number;
  total: number;
  now: Date;
}): { label: string; tone: "done" | "est" | "none" } {
  const { startedAt, lastStampAt, completed, total, now } = args;
  if (!startedAt) return { label: "No estimate", tone: "none" };
  const remaining = total - completed;
  if (remaining <= 0) {
    return { label: `done ${fmtStamp(lastStampAt ?? startedAt)}`, tone: "done" };
  }
  const startMin = stampToMinutes(startedAt);
  const lastMin = lastStampAt ? stampToMinutes(lastStampAt) : startMin;
  const nowMin = now.getHours() * 60 + now.getMinutes();

  let perStop = DEFAULT_STOP_MINUTES;
  if (completed >= 2 && lastMin > startMin) {
    perStop = Math.min(MAX_STOP_MINUTES, Math.max(MIN_STOP_MINUTES, (lastMin - startMin) / completed));
  }
  const from = Math.max(nowMin, lastMin);
  const endMin = from + remaining * perStop;
  if (endMin >= 24 * 60) return { label: "est after midnight", tone: "est" };
  return { label: `est ${minutesToClock(endMin)}`, tone: "est" };
}

/**
 * Count of not-deleted photos on each of these stops, keyed by stop id.
 *
 * Three literal queries rather than one parameterised on the column name:
 * the schema audit (scripts/schema-audit) validates every select and filter
 * column against the live schema, and it can only do that when the column is
 * a string literal at the call site. A `.select(column)` would be skipped as
 * unchecked, which is the one way a renamed column could reach production
 * unnoticed.
 */
async function countPhotos(column: "visit_id" | "job_id" | "request_id", ids: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let i = 0; i < ids.length; i += PHOTO_ID_CHUNK) {
    const chunk = ids.slice(i, i + PHOTO_ID_CHUNK);
    const { data, error } =
      column === "visit_id"
        ? await supabase.from("location_photos").select("visit_id").in("visit_id", chunk).is("deleted_at", null)
        : column === "job_id"
        ? await supabase.from("location_photos").select("job_id").in("job_id", chunk).is("deleted_at", null)
        : await supabase.from("location_photos").select("request_id").in("request_id", chunk).is("deleted_at", null);
    if (error) throw error;
    for (const row of (data ?? []) as Array<Record<string, string | null>>) {
      const id = row[column];
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

interface TodaysOperationsPanelProps {
  /** Day to show. Defaults to today. */
  date?: Date;
  /**
   * Offered when the panel is showing some other day, so the reader can snap
   * back without hunting for today's column on the board above.
   */
  onBackToToday?: () => void;
}

export default function TodaysOperationsPanel({ date, onBackToToday }: TodaysOperationsPanelProps = {}) {
  const navigate = useNavigate();
  const techNames = useTechNames();
  const today = date ?? new Date();
  const dateStr = format(today, "yyyy-MM-dd");
  const showingToday = isTodayFn(today);

  const [techs, setTechs] = useState<Tech[]>([]);
  const [visits, setVisits] = useState<Stop[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  /** `${kind}:${id}` → photos on that stop. Only populated when the flag is on. */
  const [photoCounts, setPhotoCounts] = useState<Map<string, number> | null>(null);

  // The company's call, off by default. The settings tab invalidates
  // ["company-settings"] on save, which this key sits under.
  const { data: flagMissingPhotos = false } = useQuery({
    queryKey: ["company-settings", "flag_missing_photos"],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("flag_missing_photos")
        .maybeSingle();
      if (error) throw error;
      return data?.flag_missing_photos === true;
    },
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [tRes, vRes, jRes, rRes] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name").order("full_name"),
        supabase
          .from("visits")
          .select(
            "id, agent_id, status, visit_type, scheduled_time, route_order, navigated_at, started_at, created_at, created_by, locations(name, address, customers(name))"
          )
          .eq("scheduled_date", dateStr)
          .not("status", "eq", "cancelled")
          .order("route_order", { ascending: true }),
        // Cancelling a job and trashing it are different acts. This board
        // already hid the cancelled ones; `jobs` is soft-deleted, so without
        // the `deleted_at` fence a job the operator put in the trash is still
        // a live stop on the dispatcher's day.
        supabase
          .from("jobs")
          .select(
            "id, assigned_agent_id, status, scheduled_time, route_order, title, created_at, created_by, completed_at, updated_at, customers(name, address), locations(name, address)"
          )
          .is("deleted_at", null)
          .eq("scheduled_date", dateStr)
          .not("status", "eq", "cancelled"),
        // request_status is (new, PENDING, SUCCESS, triaged, scheduled, ERROR,
        // converted, closed, cancelled) — it has no 'archived'. Filtering on a
        // value outside the enum fails the cast and 400s the WHOLE query, so
        // this panel showed no requests at all rather than hiding dead ones.
        supabase
          .from("work_orders")
          .select(
            "id, assigned_to, status, scheduled_time, route_order, title, created_at, created_by, updated_at, location_override, customers(name, address), locations(name, address)"
          )
          .eq("scheduled_date", dateStr)
          .not("status", "in", "(closed,cancelled)"),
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
        created_at: v.created_at,
        created_by: v.created_by,
        navigated_at: v.navigated_at,
        started_at: v.started_at,
        customerName: v.locations?.customers?.name ?? null,
        locationLabel: v.locations?.address || v.locations?.name || null,
        typeLabel: ROUTE_TYPES.has(v.visit_type || "") ? "Route" : "Visit",
      }));
      const jobStops: Stop[] = ((jRes.data || []) as any[]).map((j) => ({
        id: j.id,
        kind: "job",
        agent_id: j.assigned_agent_id,
        // NORMALISE INTO THE PANEL'S OWN VOCABULARY. Every counter below tests
        // for "completed", which is what visits and work orders already speak.
        // Jobs speak the job_status enum -- `complete` and `invoiced`, never
        // `completed`, and `unscheduled`, never `pending` -- and this mapper
        // once passed them through untouched, so a finished job was never
        // counted done: the Jobs tile read 0/1, the tech row 0/1, no green
        // check on the stop, and activity_at stayed null so the day-start
        // estimate ignored the completion stamp.
        status:
          j.status === "complete" || j.status === "invoiced"
            ? "completed"
            : j.status === "unscheduled" || j.status === "pending"
            ? "scheduled"
            : j.status,
        visit_type: null,
        scheduled_time: j.scheduled_time ?? null,
        route_order: j.route_order ?? JOB_ORDER_FALLBACK,
        created_at: j.created_at,
        created_by: j.created_by,
        activity_at:
          j.status === "complete" || j.status === "invoiced"
            ? j.completed_at ?? j.updated_at ?? null
            : j.status === "in_progress"
            ? j.updated_at ?? null
            : null,
        customerName: j.customers?.name ?? null,
        locationLabel: j.locations?.address || j.locations?.name || j.customers?.address || j.title || null,
        typeLabel: "Job",
      }));
      const requestStops: Stop[] = ((rRes.data || []) as any[]).map((r) => ({
        id: r.id,
        kind: "request",
        agent_id: r.assigned_to,
        status: (r.status === "assessment_complete" || r.status === "converted") ? "completed" : r.status,
        visit_type: null,
        scheduled_time: r.scheduled_time ?? null,
        route_order: r.route_order ?? REQUEST_ORDER_FALLBACK,
        created_at: r.created_at,
        created_by: r.created_by,
        activity_at:
          r.status === "assessment_complete" || r.status === "converted" || r.status === "completed"
            ? r.updated_at ?? null
            : null,
        customerName: r.customers?.name ?? null,
        locationLabel:
          r.location_override?.address ||
          r.locations?.address ||
          r.locations?.name ||
          r.customers?.address ||
          r.title ||
          null,
        typeLabel: "Work order",
      }));

      setVisits([...visitStops, ...jobStops, ...requestStops]);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [dateStr]);

  // Photo tallies, only when the company asked for them. A separate effect so
  // flipping the setting never refetches the day, and a day change never waits
  // on the photo count.
  useEffect(() => {
    if (!flagMissingPhotos) {
      setPhotoCounts(null);
      return;
    }
    if (visits.length === 0) {
      setPhotoCounts(new Map());
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [byVisit, byJob, byRequest] = await Promise.all([
          countPhotos("visit_id", visits.filter((v) => v.kind === "visit").map((v) => v.id)),
          countPhotos("job_id", visits.filter((v) => v.kind === "job").map((v) => v.id)),
          countPhotos("request_id", visits.filter((v) => v.kind === "request").map((v) => v.id)),
        ]);
        if (cancelled) return;
        const merged = new Map<string, number>();
        byVisit.forEach((n, id) => merged.set(`visit:${id}`, n));
        byJob.forEach((n, id) => merged.set(`job:${id}`, n));
        byRequest.forEach((n, id) => merged.set(`request:${id}`, n));
        setPhotoCounts(merged);
      } catch (err) {
        // A failed count must not become "every stop is missing a photo".
        console.error("Couldn't count stop photos", err);
        if (!cancelled) setPhotoCounts(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flagMissingPhotos, visits]);

  /** True only when the flag is on, the count is known, and the stop is finished with none. */
  const isMissingPhotos = (v: Stop): boolean =>
    !!photoCounts && v.status === "completed" && (photoCounts.get(`${v.kind}:${v.id}`) ?? 0) === 0;

  /** The stamp that proves the tech was there, or null until they were. */
  const checkedInAt = (v: Stop): string | null => {
    for (const s of [v.started_at, v.navigated_at, v.activity_at]) {
      if (s && format(new Date(s), "yyyy-MM-dd") === dateStr) return s;
    }
    return null;
  };

  const byTech = useMemo(() => {
    const now = new Date();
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
          // Position comes from route_order only, with a stable id tiebreak —
          // identical to the Route Dashboard. Scheduled time is a suggestion
          // and never affects route position.
          const ao = a.route_order ?? JOB_ORDER_FALLBACK;
          const bo = b.route_order ?? JOB_ORDER_FALLBACK;
          if (ao !== bo) return ao - bo;
          return String(a.id).localeCompare(String(b.id));
        });
        const routeStops = vs.filter((v) => v.kind === "visit" && ROUTE_TYPES.has(v.visit_type || ""));
        const workOrders = vs.filter((v) => !(v.kind === "visit" && ROUTE_TYPES.has(v.visit_type || "")));
        const completed = vs.filter((v) => v.status === "completed").length;
        const total = vs.length;
        // Day start = the first real signal from the tech: a navigation tap or
        // check-in on a route visit, or work/job activity (started or completed).
        // Scheduled times never set the start time.
        const stamps = vs
          .flatMap((v) => [v.navigated_at, v.started_at, v.activity_at])
          .filter((s): s is string => !!s)
          // Ignore stamps that fall outside the day being shown.
          .filter((s) => format(new Date(s), "yyyy-MM-dd") === dateStr)
          .sort();
        const startedAt = stamps[0] ?? null;
        const lastStampAt = stamps[stamps.length - 1] ?? null;
        const forecast = forecastEnd({ startedAt, lastStampAt, completed, total, now });
        const missingPhotos = photoCounts ? vs.filter(isMissingPhotos).length : 0;
        return {
          user_id: id,
          name: techName.get(id) || "Unnamed",
          visits: vs,
          routeStops: routeStops.length,
          workOrders: workOrders.length,
          completed,
          total,
          startedAt,
          forecast,
          missingPhotos,
        };
      })
      .filter((t) => t.total > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
    // isMissingPhotos closes over photoCounts, which is in the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visits, techs, dateStr, photoCounts]);

  const totalStops = visits.length;
  const isRouteStop = (v: Stop) => v.kind === "visit" && ROUTE_TYPES.has(v.visit_type || "");
  const totalRoute = visits.filter(isRouteStop).length;
  const totalJobs = visits.filter((v) => v.kind === "job").length;
  const totalWork = totalStops - totalRoute - totalJobs;
  const completedTotal = visits.filter((v) => v.status === "completed").length;
  const completedRoute = visits.filter((v) => v.status === "completed" && isRouteStop(v)).length;
  const completedJobs = visits.filter((v) => v.kind === "job" && v.status === "completed").length;
  const completedWork = completedTotal - completedRoute - completedJobs;
  const missingPhotosTotal = photoCounts ? visits.filter(isMissingPhotos).length : 0;

  const summary: Array<{ label: string; done: number; total: number } | { label: string; flag: number }> = [
    { label: "Total stops", done: completedTotal, total: totalStops },
    { label: "Route stops", done: completedRoute, total: totalRoute },
    { label: "Work orders", done: completedWork, total: totalWork },
    { label: "Jobs", done: completedJobs, total: totalJobs },
  ];
  if (flagMissingPhotos) summary.push({ label: "Missing photos", flag: missingPhotosTotal });

  return (
    <div className="rounded-2xl glass-panel overflow-hidden">
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {/* The title names the day, not "today", once the board above has
                picked something else -- otherwise a Tuesday panel headed
                "Today's operations" reads as a bug. */}
            <h3 className="text-base font-bold text-foreground">
              {showingToday ? "Today's operations" : `${format(today, "EEEE")}'s operations`}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">{format(today, "EEEE, MMMM d, yyyy")}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!showingToday && onBackToToday && (
              <button
                type="button"
                onClick={onBackToToday}
                className="inline-flex items-center gap-1 rounded-full border border-[hsl(var(--aqua)/0.35)] bg-[hsl(var(--aqua)/0.10)] px-2.5 py-1 text-[11px] font-semibold text-[hsl(var(--aqua))] transition-colors hover:bg-[hsl(var(--aqua)/0.18)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <RotateCcw className="h-3 w-3" /> Today
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate("/schedule")}
              className="text-xs font-semibold text-primary hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {showingToday ? "Manage today's schedule" : "Manage schedule"}
            </button>
          </div>
        </div>
      </div>

      {/* Summary strip. While the day is still loading these show a placeholder,
          not "0/0": a zero that means "nothing yet" is indistinguishable from a
          zero that means "nobody has a stop today". */}
      <div className={`mx-4 mb-3 grid grid-cols-2 gap-2 ${flagMissingPhotos ? "sm:grid-cols-5" : "sm:grid-cols-4"}`}>
        {summary.map((s) => {
          if ("flag" in s) {
            const hot = s.flag > 0;
            return (
              <div
                key={s.label}
                className={`rounded-xl border px-3.5 py-3 transition-colors ${
                  hot ? "border-destructive/30 bg-destructive/5" : "border-border/70 bg-gradient-to-br from-[hsl(var(--aqua)/0.06)] to-transparent"
                }`}
              >
                <p className="text-[11px] text-muted-foreground">{s.label}</p>
                {loading || !photoCounts ? (
                  <Skeleton className="mt-1 h-6 w-14" />
                ) : (
                  <p className={`mt-0.5 flex items-center gap-1.5 text-xl font-extrabold tabular-nums ${hot ? "text-destructive" : "text-foreground"}`}>
                    <ImageOff className="h-4 w-4" aria-hidden="true" />
                    {s.flag}
                  </p>
                )}
                <p className="mt-1.5 text-[10px] text-muted-foreground">finished, no photo</p>
              </div>
            );
          }
          const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
          return (
            <div
              key={s.label}
              className="rounded-xl border border-border/70 bg-gradient-to-br from-[hsl(var(--aqua)/0.06)] to-transparent px-3.5 py-3 transition-colors"
            >
              <p className="text-[11px] text-muted-foreground">{s.label}</p>
              {loading ? (
                <Skeleton className="mt-1 h-6 w-14" />
              ) : (
                <>
                  <p className="text-xl font-extrabold text-foreground tabular-nums">
                    {s.done}
                    <span className="text-sm font-semibold text-muted-foreground">/{s.total}</span>
                  </p>
                  {/* Water-level bar: how far through the day this bucket is. */}
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <div
                      className="h-full rounded-full bg-[hsl(var(--aqua))] transition-[width] duration-500 ease-out"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Tech list */}
      <div className="px-3 pb-3 space-y-2">
        {loading && (
          <div className="space-y-2" role="status" aria-label="Loading today's stops">
            {[0, 1].map((i) => (
              <div key={i} className="rounded-xl border border-border bg-card px-3 py-2.5 flex items-center gap-3">
                <Skeleton className="h-4 w-4 rounded" />
                <Skeleton className="h-4 w-32" />
                <Skeleton className="ml-auto h-3 w-24" />
              </div>
            ))}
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
              {/* On a phone the name gets its own line and the start / progress /
                  estimate group wraps beneath it, instead of squeezing the name
                  down to "E…" beside three fixed-width columns. */}
              <button
                type="button"
                onClick={() => setExpanded(isOpen ? null : tech.user_id)}
                aria-expanded={isOpen}
                className="w-full px-3 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-left hover:bg-muted/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
              >
                {isOpen ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
                )}
                <p className="text-sm font-bold text-foreground flex-1 min-w-0 truncate">
                  {tech.name}
                </p>
                <div className="flex w-full items-center gap-3 pl-7 sm:w-auto sm:pl-0">
                  {tech.missingPhotos > 0 && (
                    <span
                      className="flex items-center gap-1 text-xs font-bold tabular-nums text-destructive shrink-0"
                      title={`${tech.missingPhotos} finished ${tech.missingPhotos === 1 ? "stop has" : "stops have"} no photo`}
                    >
                      <ImageOff className="h-3.5 w-3.5" aria-hidden="true" />
                      {tech.missingPhotos}
                      <span className="sr-only"> stops missing photos</span>
                    </span>
                  )}
                  <div className="flex items-center gap-1.5 text-xs text-success shrink-0">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className={`font-semibold ${tech.startedAt ? "" : "text-muted-foreground"}`}>
                      {fmtStamp(tech.startedAt)}
                    </span>
                  </div>
                  <div className="hidden sm:block w-32 h-1.5 rounded-full bg-muted overflow-hidden shrink-0" aria-hidden="true">
                    <div className="h-full bg-success transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums shrink-0 sm:w-12 sm:text-right">
                    {tech.completed}/{tech.total}
                  </span>
                  <span
                    className={`text-xs shrink-0 sm:w-24 sm:text-right tabular-nums ${
                      tech.forecast.tone === "done" ? "font-semibold text-success" : "text-muted-foreground"
                    }`}
                  >
                    {tech.forecast.label}
                  </span>
                </div>
              </button>

              {isOpen && (
                <div className="border-t border-border bg-muted/20 px-3 py-3">
                  {/* Five columns need ~560px. Below md the location stacks
                      under the customer and "Added" steps aside, so a row fits
                      a phone instead of clipping at the card edge. */}
                  <div className="grid grid-cols-[96px_minmax(0,1fr)_auto] md:grid-cols-[96px_1fr_1.2fr_190px_100px] gap-2 md:gap-3 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider pb-2 border-b border-border/60 mb-2">
                    <span>Check-in</span>
                    <span>Customer</span>
                    <span className="hidden md:block">Service location</span>
                    <span className="hidden md:block">Added</span>
                    <span className="text-right">Type</span>
                  </div>
                  <div className="space-y-1">
                    {tech.visits.map((v, i) => {
                      const checkedIn = checkedInAt(v);
                      // Until the tech is there, the cell is a forecast: the
                      // scheduled time if one was set, otherwise the day start
                      // walked forward a default stop at a time.
                      const est = v.scheduled_time
                        ? fmtTime(v.scheduled_time)
                        : tech.startedAt
                        ? minutesToClock(stampToMinutes(tech.startedAt) + i * DEFAULT_STOP_MINUTES)
                        : null;
                      const missing = isMissingPhotos(v);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() =>
                            navigate(
                              v.kind === "visit"
                                ? `/visit/${v.id}`
                                : v.kind === "job"
                                ? `/jobs/${v.id}`
                                : `/requests/${v.id}`
                            )
                          }
                          className="w-full grid grid-cols-[96px_minmax(0,1fr)_auto] md:grid-cols-[96px_1fr_1.2fr_190px_100px] gap-2 md:gap-3 items-center py-1.5 px-1 rounded-md hover:bg-card text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums ${
                                v.status === "completed"
                                  ? "bg-success/15 text-success"
                                  : i === 0
                                  ? "bg-primary/15 text-primary"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {i + 1}
                            </span>
                            {checkedIn ? (
                              <span className="text-xs font-semibold text-foreground tabular-nums" title="Checked in">
                                {fmtStamp(checkedIn)}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground tabular-nums" title="Estimated">
                                {est ? `est ${est}` : "—"}
                              </span>
                            )}
                          </div>
                          {/* One cell on a phone; two grid columns from md up. */}
                          <div className="min-w-0 md:contents">
                            <span className="flex min-w-0 items-center gap-1.5 text-xs text-foreground">
                              {missing && (
                                <ImageOff
                                  className="h-3.5 w-3.5 shrink-0 text-destructive"
                                  aria-label="No photo on this stop"
                                />
                              )}
                              <span className="truncate">{v.customerName || "—"}</span>
                            </span>
                            <span className="block min-w-0 text-xs text-muted-foreground truncate">
                              {v.locationLabel || "—"}
                            </span>
                          </div>
                          <span className="hidden md:block min-w-0 text-[10px] text-muted-foreground truncate">
                            {v.created_at ? `${format(new Date(v.created_at), "MMM d, yyyy · h:mm a")} · ${v.created_by ? techNames[v.created_by] || "Unknown user" : "System/import"}` : "—"}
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
