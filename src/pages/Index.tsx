import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, addDays, startOfWeek, startOfMonth, endOfMonth, endOfWeek, isSameDay } from "date-fns";
import { CalendarDays, CheckCircle2, Loader2, ChevronRight, ChevronLeft, X, Droplets, AlertTriangle, ClipboardList, FileText, Wrench, Receipt, UserPlus, MessageSquarePlus, FilePlus2, Hammer, ReceiptText, Settings2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import TechCard from "@/components/route/TechCard";
import TodaysOperationsPanel from "@/components/TodaysOperationsPanel";
import WeeklyRouteChanges from "@/components/WeeklyRouteChanges";
import MobileHeader from "@/components/MobileHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePermissions } from "@/hooks/usePermissions";
import { toast } from "@/hooks/use-toast";
import { warmAllRouteData } from "@/lib/route-data-prefetch";
import { toDateOnlyString } from "@/lib/date-only";
import { isValidCadenceDate } from "@/lib/visit-cadence";

interface TechSummary {
  user_id: string;
  full_name: string;
  completed: number;
  total: number;
  startTime: string;
  endTime: string;
  photoCount: number;
  visitCount: number;
  jobCount: number;
  requestCount: number;
}

type VisitRow = {
  id: string;
  status: string;
  visit_type: string;
  scheduled_date: string;
  scheduled_time: string | null;
  agent_id: string;
  locations?: { name: string; address: string; customers?: { name: string } | null } | null;
};

const visitTypeLabels: Record<string, string> = {
  weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly",
  repair: "Repair", service_call: "Service Call", sales_call: "Sales Call",
};

const statusColors: Record<string, string> = {
  pending: "bg-muted text-muted-foreground",
  scheduled: "bg-primary/10 text-primary",
  in_progress: "bg-[hsl(var(--warning)/0.15)] text-[hsl(var(--warning))]",
  completed: "bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]",
  on_hold: "bg-muted text-muted-foreground",
  cancelled: "bg-destructive/10 text-destructive",
  skipped: "bg-muted text-muted-foreground",
};

function useDebouncedCallback(fn: () => void, delay: number) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  return useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, delay);
  }, [fn, delay]);
}

/**
 * The just-in-time materializer below runs on every dashboard fetch, and a
 * stop it cannot claim stays unclaimable — so the same shortfall would resurface
 * on each refocus and each poll. Report a given day's shortfall once per session
 * and let a change in the number speak again.
 */
const jitShortfallSeen = new Set<string>();
function reportJitShortfall(key: string, t: { title: string; description: string }) {
  if (jitShortfallSeen.has(key)) return;
  jitShortfallSeen.add(key);
  toast({ ...t, variant: "destructive" });
}

async function fetchDashboardData(dateStr: string, canViewAllRoutes: boolean, userId: string | undefined) {
  const selectedDayOfWeek = new Date(dateStr + "T12:00:00").getDay();
  const profilesQuery = supabase.from("profiles").select("user_id, full_name, agent_type").order("full_name");
  const visitQuery = supabase.from("visits").select("agent_id, status, started_at, completed_at, property_id").eq("scheduled_date", dateStr);
  // `jobs` is soft-deleted. This query already drops cancelled jobs from the
  // day's numbers, but a DELETED job is further gone than a cancelled one and
  // was still being counted: it inflated the per-technician job count, the
  // completed count and therefore the completion percentage on the operator's
  // home screen. Same fence as the pipeline read at the bottom of this file.
  const jobQuery = supabase.from("jobs").select("assigned_agent_id, status, completed_at, created_at").is("deleted_at", null).eq("scheduled_date", dateStr).not("status", "eq", "cancelled");
  const requestQuery = supabase.from("work_orders").select("assigned_to, status, updated_at").eq("scheduled_date", dateStr).not("status", "eq", "closed").not("assigned_to", "is", null);
  const locsQuery = supabase
    .from("route_assignments")
    .select("id, property_id, agent_id, visit_frequency, route_order, anchor_date, end_date, day_of_week")
    .eq("day_of_week", selectedDayOfWeek)
    .eq("active", true);
  // Photos are soft-deleted too, so a photo the company removed was still
  // credited to the technician who uploaded it in the day's photo count.
  const photosQuery = supabase.from("location_photos").select("uploaded_by").is("deleted_at", null).gte("created_at", dateStr + "T00:00:00").lt("created_at", dateStr + "T23:59:59.999");

  if (!canViewAllRoutes && userId) {
    visitQuery.eq("agent_id", userId);
    jobQuery.eq("assigned_agent_id", userId);
    requestQuery.eq("assigned_to", userId);
    locsQuery.eq("agent_id", userId);
    photosQuery.eq("uploaded_by", userId);
  }

  const [
    { data: profiles, error: profilesErr },
    { data: visits, error: visitsErr },
    { data: jobsData, error: jobsErr },
    { data: requestsData, error: requestsErr },
    { data: assignedLocs, error: assignedLocsErr },
    { data: photosData, error: photosErr },
  ] = await Promise.all([
    profilesQuery, visitQuery, jobQuery, requestQuery, locsQuery, photosQuery,
  ]);

  // Two of these six are not display data, and both fail in the direction that
  // costs work rather than the one that shows it:
  //
  //   visits       -> `existingKeys`, the EXCLUSION set that decides which route
  //                   stops are missing. Empty, every assignment looks missing
  //                   and this function proposes materializing the whole day
  //                   again. (The liveOnDate re-read below is what has been
  //                   stopping those inserts from landing -- a second guard
  //                   doing the first guard's job.)
  //   assignedLocs -> the opposite: empty means "nothing is due", so the day is
  //                   never materialized at all and the board is simply short
  //                   stops, with no shortfall reported because that whole
  //                   branch is skipped.
  //
  // `profiles` empty is the one an operator sees: techMap ends up empty and the
  // route overview renders "No routes scheduled -- try selecting a different
  // day" on a day that is fully booked.
  const readError = firstReadError([
    ["profiles", profilesErr],
    ["visits", visitsErr],
    ["jobs", jobsErr],
    ["work orders", requestsErr],
    ["route assignments", assignedLocsErr],
    ["location photos", photosErr],
  ]);
  if (readError) throw readError;

  const existingKeys = new Set((visits || []).map(v => `${v.agent_id}::${v.property_id}`));
  // Only materialize stops that are genuinely due on this date:
  //  - never backfill a past date (that's how future-dated assignments leaked
  //    onto yesterday's route),
  //  - respect the assignment's anchor date + cadence and its end date.
  const todayStr = toDateOnlyString(new Date());
  const missingLocs = dateStr < todayStr
    ? []
    : (assignedLocs || []).filter((ra: any) => {
        if (existingKeys.has(`${ra.agent_id}::${ra.property_id}`)) return false;
        if (ra.end_date && dateStr > ra.end_date) return false;
        if (ra.anchor_date && dateStr < ra.anchor_date) return false;
        return isValidCadenceDate(dateStr, ra.anchor_date, ra.visit_frequency, ra.day_of_week);
      });

  let finalVisits = visits;
  if (missingLocs.length > 0) {
    const newVisits = missingLocs.map((ra: any, i) => ({
      property_id: ra.property_id,
      agent_id: ra.agent_id,
      route_assignment_id: ra.id,
      scheduled_date: dateStr,
      visit_type: "recurring" as const,
      route_order: ra.route_order ?? ((visits?.length || 0) + i),
      status: "scheduled" as const,
    }));
    // The collision has to be found BEFORE the insert. PostgREST cannot express
    // the ON CONFLICT this needs.
    //
    // The old comment here claimed that dropping the onConflict target makes
    // PostgREST emit an untargeted ON CONFLICT DO NOTHING that absorbs either
    // unique key. MEASURED against this database, through the app's own
    // session, it does not: `Prefer: resolution=ignore-duplicates` with no
    // `on_conflict` parameter targets the PRIMARY KEY alone, and a row hitting
    // either visits_assignment_date_uk or visits_one_live_per_property_date
    // comes back 409 / 23505 with the WHOLE batch unwritten. One pool already
    // booked under another technician was therefore costing the board EVERY
    // stop it was about to materialize for the day -- behind a console.warn.
    //
    // `existingKeys` cannot see that pool: it is keyed agent_id::property_id,
    // so a visit on the same property under a different agent does not match.
    // Read the day's live visits once and filter against the two index
    // predicates directly. Paginated on `id`, a UNIQUE key -- a tenant-wide day
    // can exceed the 1000-row cap, and LIMIT/OFFSET without a unique sort is
    // free to repeat a row on one page and drop it from another.
    const liveOnDate = await paginateAll<any>((from, to) =>
      supabase
        .from("visits")
        .select("property_id, route_assignment_id, status, job_id")
        .eq("scheduled_date", dateStr)
        .order("id", { ascending: true })
        .range(from, to)
    ).catch((err) => {
      console.warn("[dashboard] could not read the day's visits before materializing", err);
      return null;
    });
    // The two indexes are partial on DIFFERENT predicates, so they are filtered
    // apart rather than with one WHERE clause: the property/date key applies
    // only to (status <> 'cancelled' AND job_id IS NULL), the assignment/date
    // key to every row that carries an assignment, cancelled ones included.
    const bookedProps = new Set(
      (liveOnDate || [])
        .filter((v: any) => v.status !== "cancelled" && v.job_id === null)
        .map((v: any) => v.property_id as string),
    );
    const bookedAssignments = new Set(
      (liveOnDate || []).map((v: any) => v.route_assignment_id as string | null).filter(Boolean),
    );
    // A failed read must not be taken as "nothing is booked" -- that is the
    // batch-killing insert again. Skip materializing this pass instead.
    const freeVisits = liveOnDate === null
      ? []
      : newVisits.filter(
          (v) => !bookedProps.has(v.property_id) && !bookedAssignments.has(v.route_assignment_id),
        );
    const { data: landed, error: insertErr } = freeVisits.length
      ? await supabase.from("visits").insert(freeVisits).select("id")
      : { data: [] as { id: string }[], error: null };
    if (liveOnDate === null) {
      reportJitShortfall(`${dateStr}:unread`, {
        title: `Route stops for ${dateStr} could not be checked for conflicts`,
        description: "Nothing was added this pass, so the board may be short. Refresh to try again.",
      });
    } else if (insertErr) {
      console.warn("[dashboard] JIT visit insert failed", insertErr);
      reportJitShortfall(`${dateStr}:error`, {
        title: "Some of today's route stops could not be created",
        description: insertErr.message,
      });
    } else if ((landed?.length ?? 0) < newVisits.length) {
      const taken = newVisits.length - (landed?.length ?? 0);
      reportJitShortfall(`${dateStr}:${taken}`, {
        title: `${taken} route stop${taken === 1 ? "" : "s"} missing from ${dateStr}`,
        description: `${taken === 1 ? "That pool is" : "Those pools are"} already booked on that date under another route, so the stop was not added. Reassign it on the Route Dashboard.`,
      });
    }
    const refetchQuery = supabase.from("visits").select("agent_id, status, started_at, completed_at, property_id").eq("scheduled_date", dateStr);
    if (!canViewAllRoutes && userId) refetchQuery.eq("agent_id", userId);
    // This assignment REPLACES the day's visits wholesale. Unbound, a failed
    // re-read set finalVisits to null and every technician's card reported 0
    // stops -- on a day whose stops this function had just materialized.
    const { data: refreshed, error: refreshedErr } = await refetchQuery;
    if (refreshedErr) throw refreshedErr;
    finalVisits = refreshed;
  }

  const techMap = new Map<string, TechSummary>();
  const techProfiles = canViewAllRoutes ? (profiles || []) : (profiles || []).filter(p => p.user_id === userId);

  for (const p of techProfiles) {
    techMap.set(p.user_id, { user_id: p.user_id, full_name: p.full_name, completed: 0, total: 0, startTime: "", endTime: "", photoCount: 0, visitCount: 0, jobCount: 0, requestCount: 0 });
  }

  for (const v of (finalVisits || [])) {
    const tech = techMap.get(v.agent_id);
    if (tech) {
      tech.total++;
      tech.visitCount++;
      if (v.status === "completed") tech.completed++;
      if (v.started_at) {
        const t = format(new Date(v.started_at), "h:mm a").toLowerCase();
        if (!tech.startTime || t < tech.startTime) tech.startTime = t;
      }
      if (v.completed_at) {
        const t = format(new Date(v.completed_at), "h:mm a").toLowerCase();
        if (!tech.endTime || t > tech.endTime) tech.endTime = t;
      }
    }
  }

  for (const j of (jobsData || [])) {
    const tech = techMap.get(j.assigned_agent_id);
    if (tech) {
      tech.total++;
      tech.jobCount++;
      if (j.status === "complete") tech.completed++;
      if (j.completed_at) {
        const t = format(new Date(j.completed_at), "h:mm a").toLowerCase();
        if (!tech.endTime || t > tech.endTime) tech.endTime = t;
      }
    }
  }

  for (const r of (requestsData || [])) {
    const tech = techMap.get(r.assigned_to);
    if (tech) {
      tech.total++;
      tech.requestCount++;
      if (r.status === "converted" || r.status === "triaged") tech.completed++;
    }
  }

  // Count photos per tech
  for (const photo of (photosData || [])) {
    if (photo.uploaded_by) {
      const tech = techMap.get(photo.uploaded_by);
      if (tech) tech.photoCount++;
    }
  }

  // Hide staff with no stops for the day — even for managers/admins viewing all routes.
  return Array.from(techMap.values()).filter(t => t.total > 0).sort((a, b) => a.full_name.localeCompare(b.full_name));
}

/**
 * `Promise.all` does NOT reject when a Supabase read fails. A failed select
 * still RESOLVES, as `{ data: null, error }` -- so array-destructuring the
 * results and binding only `data`/`count` discards every error in the batch,
 * and the `|| []` / `?? 0` on the next line turns a 400 into "this tenant has
 * no rows". The dashboard then prints a confident zero: $0 receivables and 0
 * past-due invoices look exactly like a company that has been paid.
 *
 * Turn the first failure into a real throw so React Query reports it. The
 * caller MUST have an error branch -- React Query does not propagate a queryFn
 * throw to an error boundary, it sets isError and leaves data undefined.
 */
function firstReadError(reads: Array<[string, unknown]>): Error | null {
  for (const [label, err] of reads) {
    if (!err) continue;
    const detail = (err as { message?: string }).message ?? String(err);
    const wrapped = new Error(`${label} read failed: ${detail}`) as Error & { cause?: unknown };
    wrapped.cause = err;
    return wrapped;
  }
  return null;
}

async function fetchVisitCounts(selectedDate: Date, canViewAllRoutes: boolean, userId: string | undefined) {
  const today = format(selectedDate, "yyyy-MM-dd");
  // "This Week" is always the current calendar week (Sun–Sat), regardless of selected day
  const now = new Date();
  const wStart = format(startOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd");
  const wEnd = format(endOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd");

  const base = () => {
    let q = supabase.from("visits").select("id", { count: "exact", head: true }).not("status", "eq", "cancelled");
    if (!canViewAllRoutes && userId) q = q.eq("agent_id", userId);
    return q;
  };

  const unassignedQuery = supabase.from("locations").select("id", { count: "exact", head: true }).eq("monthly_service_client", true).eq("active", true).is("assigned_agent_id", null);

  const [todayRes, weekRes, unassignedRes] = await Promise.all([
    base().eq("scheduled_date", today),
    base().gte("scheduled_date", wStart).lte("scheduled_date", wEnd),
    unassignedQuery,
  ]);

  const countError = firstReadError([
    ["visits today", todayRes.error],
    ["visits this week", weekRes.error],
    ["unassigned monthly pools", unassignedRes.error],
  ]);
  if (countError) throw countError;

  return { today: todayRes.count ?? 0, week: weekRes.count ?? 0, unassigned: unassignedRes.count ?? 0 };
}

async function fetchWorkflowStats() {
  // "Overdue" is not a stored status any more — it is derived the same way the
  // Requests page derives it: still `new`, with a scheduled day already past.
  const todayStr = toDateOnlyString(new Date());
  const [
    { count: requestsNew, error: requestsNewErr },
    { count: requestsAssessment, error: requestsAssessmentErr },
    { count: requestsOverdue, error: requestsOverdueErr },
    { count: quotesDraft, error: quotesDraftErr },
    { count: quotesApproved, error: quotesApprovedErr },
    { data: quotesData, error: quotesErr },
    { data: jobsData, error: jobsErr },
    { data: invoicesData, error: invoicesErr },
    { count: monthlyPools, error: monthlyPoolsErr },
    { count: totalLocations, error: totalLocationsErr },
    { count: monthlyUnassigned, error: monthlyUnassignedErr },
  ] = await Promise.all([
    supabase.from("work_orders").select("id", { count: "exact", head: true }).eq("status", "new"),
    supabase.from("work_orders").select("id", { count: "exact", head: true }).eq("status", "triaged"),
    supabase.from("work_orders").select("id", { count: "exact", head: true }).eq("status", "new").lt("scheduled_date", todayStr),
    supabase.from("quotes").select("id", { count: "exact", head: true }).eq("status", "draft"),
    supabase.from("quotes").select("id", { count: "exact", head: true }).eq("status", "approved"),
    supabase.from("quotes").select("amount_total, status").not("status", "eq", "declined"),
    supabase.from("jobs").select("id, status, estimated_cost").is("deleted_at", null).not("status", "eq", "cancelled"),
    // Receivables, awaiting-payment, past-due and draft totals all come out of
    // this one read. Unpaged it returned 1000 of 1089 invoices and reported
    // $85,763.98 outstanding against a true $92,791.23 — $7k of money owed
    // simply absent from the dashboard. Four skinny columns page cheaply.
    // `error: null` is not decoration: paginateAll RETHROWS a PostgREST error
    // rather than handing back a null data field, so this leg rejects the whole
    // Promise.all on failure and can never carry an error of its own. Binding
    // it keeps every leg the same shape for the check below.
    paginateAll<any>((from, to) =>
      supabase.from("invoices").select("id, status, amount_due, amount_paid").order("id").range(from, to),
    ).then((data) => ({ data, error: null })),
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true),
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true),
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true).is("assigned_agent_id", null),
  ]);

  // Receivables, revenue, past-due and every "requires invoicing" count below
  // are derived from these eleven reads with `|| []` and `?? 0`. A discarded
  // error does not blank the tile, it fills it with $0 / 0 -- which is the same
  // shape a healthy, fully-collected month has. Refuse to return numbers that
  // were computed from a failed read.
  const readError = firstReadError([
    ["new requests", requestsNewErr],
    ["triaged requests", requestsAssessmentErr],
    ["overdue requests", requestsOverdueErr],
    ["draft quotes", quotesDraftErr],
    ["approved quotes", quotesApprovedErr],
    ["quotes", quotesErr],
    ["jobs", jobsErr],
    ["invoices", invoicesErr],
    ["monthly pools", monthlyPoolsErr],
    ["locations", totalLocationsErr],
    ["unassigned monthly pools", monthlyUnassignedErr],
  ]);
  if (readError) throw readError;

  // Quotes total value
  const quotesTotal = (quotesData || []).reduce((s: number, q: any) => s + (q.amount_total || 0), 0);

  // Jobs stats
  const activeJobs = (jobsData || []).filter((j: any) => j.status === "in_progress" || j.status === "scheduled").length;
  const activeJobsValue = (jobsData || []).filter((j: any) => j.status === "in_progress" || j.status === "scheduled").reduce((s: number, j: any) => s + (j.estimated_cost || 0), 0);
  const requiresInvoicing = (jobsData || []).filter((j: any) => j.status === "complete").length;
  const actionRequired = (jobsData || []).filter((j: any) => j.status === "on_hold").length;

  // Invoices stats
  const awaitingPayment = (invoicesData || []).filter((i: any) => i.status === "sent").length;
  const draftInvoices = (invoicesData || []).filter((i: any) => i.status === "draft").length;
  const pastDue = (invoicesData || []).filter((i: any) => i.status === "sent" && i.amount_due > i.amount_paid).length;
  const invoicesDraftValue = (invoicesData || []).filter((i: any) => i.status === "draft").reduce((s: number, i: any) => s + (i.amount_due || 0), 0) / 100;
  const invoicesTotal = (invoicesData || []).reduce((s: number, i: any) => s + (i.amount_due || 0), 0) / 100;

  // Receivables (amounts stored in cents)
  const receivables = (invoicesData || []).filter((i: any) => i.status === "sent").reduce((s: number, i: any) => s + ((i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;

  // Revenue this month
  const mStart = startOfMonth(new Date());
  const paidThisMonth = (invoicesData || []).filter((i: any) => i.status === "paid").reduce((s: number, i: any) => s + (i.amount_paid || 0), 0) / 100;

  return {
    requests: { new: requestsNew ?? 0, assessmentComplete: requestsAssessment ?? 0, overdue: requestsOverdue ?? 0 },
    quotes: { approved: quotesApproved ?? 0, draft: quotesDraft ?? 0, total: quotesTotal },
    jobs: { requiresInvoicing, active: activeJobs, activeValue: activeJobsValue, actionRequired },
    invoices: { awaitingPayment, draft: draftInvoices, draftValue: invoicesDraftValue, pastDue, total: invoicesTotal },
    receivables,
    revenue: paidThisMonth,
    monthlyPools: monthlyPools ?? 0,
    nonMonthlyPools: (totalLocations ?? 0) - (monthlyPools ?? 0),
    monthlyUnassigned: monthlyUnassigned ?? 0,
  };
}

async function fetchTodaysAppointments(dateStr: string, canViewAllRoutes: boolean, userId: string | undefined) {
  let q = supabase.from("visits")
    .select("id, status, visit_type, scheduled_time, agent_id, completed_at, locations(name, address, customers(name))")
    .eq("scheduled_date", dateStr)
    .not("status", "eq", "cancelled")
    .order("scheduled_time", { ascending: true });
  if (!canViewAllRoutes && userId) q = q.eq("agent_id", userId);
  // `q` is a `let`, so the no-unchecked-supabase-error rule cannot resolve it
  // back to the client and never flagged this one. Same bug all the same: an
  // unbound error here renders a tech's day as "no appointments".
  const { data, error } = await q;
  if (error) throw error;
  return (data || []) as any[];
}

function formatCurrency(n: number) {
  if (n >= 1000) return "$" + (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
  return "$" + n.toLocaleString();
}

export default function Index() {
  const { user, isAdmin, isManager, role, loading: authLoading } = useAuth();
  const canViewAllRoutes = isAdmin || isManager;
  const { canManageData } = usePermissions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [visitDrilldown, setVisitDrilldown] = useState<"today" | "week" | "unassigned" | null>(null);
  const [visitDrilldownItems, setVisitDrilldownItems] = useState<VisitRow[]>([]);
  const [unassignedPools, setUnassignedPools] = useState<any[]>([]);
  const [visitDrilldownLoading, setVisitDrilldownLoading] = useState(false);

  const weekStart = startOfWeek(selectedDate, { weekStartsOn: 0 });
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart.toISOString()]);
  const dateStr = format(selectedDate, "yyyy-MM-dd");

  // Wait until auth + role are fully resolved before firing data queries.
  // Otherwise the first fetch runs with isAdmin=false (role still null) and
  // returns only the logged-in user's visits, which then sticks in the
  // tanstack cache and looks like every tech has 0 stops.
  const authReady = !!user && !authLoading && role !== null;

  const {
    data: techs = [],
    isLoading: loading,
    isError: techsFailed,
    error: techsError,
    refetch: refetchTechs,
  } = useQuery({
    queryKey: ["dashboard-techs", dateStr, canViewAllRoutes, user?.id],
    queryFn: () => fetchDashboardData(dateStr, canViewAllRoutes, user?.id),
    enabled: authReady,
  });

  const { data: visitCounts = { today: 0, week: 0, unassigned: 0 } } = useQuery({
    queryKey: ["dashboard-visit-counts", dateStr, canViewAllRoutes, user?.id],
    queryFn: () => fetchVisitCounts(selectedDate, canViewAllRoutes, user?.id),
    enabled: authReady,
  });

  const { data: workflow, error: workflowError, refetch: refetchWorkflow } = useQuery({
    queryKey: ["dashboard-workflow"],
    queryFn: fetchWorkflowStats,
    enabled: !!user && canManageData,
    staleTime: 1000 * 60 * 2,
  });

  const { data: todaysAppts = [] } = useQuery({
    queryKey: ["dashboard-todays-appts", dateStr, canViewAllRoutes, user?.id],
    queryFn: () => fetchTodaysAppointments(dateStr, canViewAllRoutes, user?.id),
    enabled: authReady,
  });

  const invalidateDashboard = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["dashboard-techs"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard-visit-counts"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard-workflow"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard-todays-appts"] });
  }, [queryClient]);

  const debouncedInvalidate = useDebouncedCallback(invalidateDashboard, 500);

  // Techs (non-admin/non-manager) skip the multi-tech route overview and go straight to their own route
  useEffect(() => {
    // Wait for auth + role resolution before deciding — otherwise admins/managers
    // get bounced to their own route page in the brief window before roles load.
    if (authLoading) return;
    if (!user || !role) return;
    // Office/reporter staff are not field techs — sending them to their own
    // (always empty) route page locked them out of the dashboard entirely.
    if (!isAdmin && !isManager && role !== "office" && role !== "reporter") {
      navigate(`/route/${user.id}/${format(new Date(), "yyyy-MM-dd")}`, { replace: true });
    }
  }, [user, isAdmin, isManager, role, authLoading, navigate]);

  useEffect(() => {
    const channel = supabase
      .channel("index-visits")
      .on("postgres_changes", { event: "*", schema: "public", table: "visits" }, debouncedInvalidate)
      .on("postgres_changes", { event: "*", schema: "public", table: "jobs" }, debouncedInvalidate)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [debouncedInvalidate]);

  // Warm list-page data once the dashboard's primary query has finished, so
  // clicking into Customers / Jobs / Requests / Tasks / Leads is instant.
  // Uses requestIdleCallback to avoid competing with dashboard rendering.
  useEffect(() => {
    if (loading) return;
    const win = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    const handle = win.requestIdleCallback
      ? win.requestIdleCallback(() => warmAllRouteData(), { timeout: 3000 })
      : (setTimeout(warmAllRouteData, 1500) as unknown as number);
    return () => {
      if (win.requestIdleCallback) {
        (window as unknown as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback?.(handle);
      } else {
        clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
      }
    };
  }, [loading]);

  const openVisitDrilldown = async (period: "today" | "week" | "unassigned") => {
    setVisitDrilldown(period);
    setVisitDrilldownLoading(true);

    if (period === "unassigned") {
      // The tile above this list is an exact server-side count, so the list has
      // to be exact too or the two disagree with no explanation. 132 unassigned
      // pools today, but the cap is 1000 and nothing here was watching for it.
      const data = await paginateAll<any>((from, to) =>
        supabase.from("locations").select("id, name, address, city, state, customer_id, customers(name)").eq("monthly_service_client", true).eq("active", true).is("assigned_agent_id", null).order("name").order("id").range(from, to),
      );
      setUnassignedPools(data);
      setVisitDrilldownItems([]);
      setVisitDrilldownLoading(false);
      return;
    }

    // "This Week" is 1201 stops in this tenant against a 1000-row cap, so the
    // drilldown used to list 201 fewer visits than the tile the operator just
    // clicked — and the two numbers sat side by side. scheduled_date repeats
    // by the hundred, so the id is what keeps the pages from overlapping.
    const data = await paginateAll<any>((from, to) => {
      let q = supabase.from("visits").select("id, status, visit_type, scheduled_date, scheduled_time, agent_id, locations(name, address, customers(name))").not("status", "eq", "cancelled").order("scheduled_date", { ascending: true }).order("id");
      if (!canViewAllRoutes && user) q = q.eq("agent_id", user.id);
      if (period === "today") q = q.eq("scheduled_date", format(selectedDate, "yyyy-MM-dd"));
      else {
        const now = new Date();
        q = q.gte("scheduled_date", format(startOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd")).lte("scheduled_date", format(endOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd"));
      }
      return q.range(from, to);
    });
    setVisitDrilldownItems(data);
    setUnassignedPools([]);
    setVisitDrilldownLoading(false);
  };

  const totalStops = techs.reduce((s, t) => s + t.total, 0);
  const totalCompleted = techs.reduce((s, t) => s + t.completed, 0);
  const activeTechs = techs.filter(t => t.total > 0).length;

  const visitDrilldownLabel = visitDrilldown === "today" ? format(selectedDate, "EEE, MMM d") : visitDrilldown === "week" ? "This Week" : "Unassigned Pools";

  const greeting = () => {
    const h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 17) return "Good afternoon";
    return "Good evening";
  };

  const userName = user?.user_metadata?.full_name?.split(" ")[0] || "";

  // Appointment value summaries
  const apptStats = useMemo(() => {
    const total = todaysAppts.length;
    const active = todaysAppts.filter((a: any) => a.status === "in_progress").length;
    const completed = todaysAppts.filter((a: any) => a.status === "completed").length;
    const overdue = todaysAppts.filter((a: any) => a.status === "scheduled" && a.scheduled_time && new Date(`${dateStr}T${a.scheduled_time}`) < new Date()).length;
    const remaining = todaysAppts.filter((a: any) => a.status === "scheduled").length;
    return { total, active, completed, overdue, remaining };
  }, [todaysAppts, dateStr]);

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title="Dashboard"
        subtitle={format(selectedDate, "EEEE, MMMM d")}
        rightActions={
          <div className="flex items-center gap-1">
            {canManageData && (
              <button
                onClick={() => navigate("/routes/assignments")}
                className="text-primary-foreground/80 p-1.5 rounded-lg hover:bg-white/10 transition-colors"
                title="Manage route assignments"
              >
                <Settings2 className="h-5 w-5" />
              </button>
            )}
            {canManageData && (
              <button
                onClick={() => navigate("/routes/builder")}
                className="text-primary-foreground/80 p-1.5 rounded-lg hover:bg-white/10 transition-colors"
                title="Quick route builder"
              >
                <CalendarDays className="h-5 w-5" />
              </button>
            )}
          </div>
        }
      />

      <div className="p-4 pt-1 md:p-6 w-full space-y-3 md:space-y-6">
        {/* ===== GREETING + WORKFLOW BANNER ===== */}
        {canManageData && (
        <div className="hidden md:block rounded-2xl glass-panel overflow-hidden">
          <div className="pool-gradient px-4 py-5 relative overflow-hidden">
            <div className="absolute -top-16 -right-10 h-48 w-48 rounded-full bg-aqua/25 blur-3xl pointer-events-none" />
            <div className="absolute top-0 right-0 h-[2px] w-32 bg-gradient-to-l from-gold to-transparent" />
            <div className="relative flex items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-white/80">{format(new Date(), "EEEE, MMMM d")}</p>
                <h1 className="text-2xl md:text-3xl font-bold text-white tracking-tight">
                  {greeting()}{userName ? `, ${userName}` : ""}
                </h1>
              </div>
              <p className="text-[10px] font-bold text-white/80 uppercase tracking-[0.14em] shrink-0 pb-1">Workflow</p>
            </div>
          </div>

          {/* Every tile below reads `workflow?.x ?? 0`, so a failed fetch does
              not blank them -- it prints zeros that look like a quiet day.
              React Query leaves `workflow` undefined on error, so the error
              object is the only thing that can tell the two apart. */}
          {workflowError ? (
          <div className="p-3">
            <QueryErrorState
              variant="inline"
              title="Couldn't load workflow stats"
              error={workflowError}
              onRetry={() => refetchWorkflow()}
            />
          </div>
          ) : (
          <div className="p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Requests */}
            <button onClick={() => navigate("/requests")} className="rounded-2xl glass-panel p-4 text-left hover:shadow-md transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
                  <ClipboardList className="h-4 w-4 text-primary" />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Requests</span>
              </div>
              <p className="text-2xl font-bold text-foreground">{workflow?.requests.new ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">New</p>
              <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                <p>Assessments complete ({workflow?.requests.assessmentComplete ?? 0})</p>
                <p>Overdue ({workflow?.requests.overdue ?? 0})</p>
              </div>
            </button>

            {/* Quotes */}
            <button onClick={() => navigate("/quotes")} className="rounded-2xl glass-panel p-4 text-left hover:shadow-md transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-[hsl(42,78%,50%/0.12)] flex items-center justify-center">
                  <FileText className="h-4 w-4 text-accent" />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Quotes</span>
                {workflow && <span className="text-xs text-muted-foreground ml-auto">{formatCurrency(workflow.quotes.total)}</span>}
              </div>
              <p className="text-2xl font-bold text-foreground">{workflow?.quotes.approved ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">Approved</p>
              <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                <p>Draft ({workflow?.quotes.draft ?? 0})</p>
              </div>
            </button>

            {/* Jobs */}
            <button onClick={() => navigate("/jobs")} className="rounded-2xl glass-panel p-4 text-left hover:shadow-md transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-[hsl(152,58%,40%/0.12)] flex items-center justify-center">
                  <Wrench className="h-4 w-4 text-[hsl(var(--success))]" />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Jobs</span>
                {workflow && <span className="text-xs text-muted-foreground ml-auto">{formatCurrency(workflow.jobs.activeValue)}</span>}
              </div>
              <p className="text-2xl font-bold text-foreground">{workflow?.jobs.requiresInvoicing ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">Requires invoicing</p>
              <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                <p>Active ({workflow?.jobs.active ?? 0})</p>
                <p>Action required ({workflow?.jobs.actionRequired ?? 0})</p>
              </div>
            </button>

            {/* Invoices */}
            <button onClick={() => navigate("/invoices")} className="rounded-2xl glass-panel p-4 text-left hover:shadow-md transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-[hsl(260,55%,55%/0.12)] flex items-center justify-center">
                  <Receipt className="h-4 w-4 text-[hsl(260,55%,55%)]" />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Invoices</span>
                {workflow && <span className="text-xs text-muted-foreground ml-auto">{formatCurrency(workflow.invoices.total)}</span>}
              </div>
              <p className="text-2xl font-bold text-foreground">{workflow?.invoices.awaitingPayment ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">Awaiting payment</p>
              <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                <p>Draft ({workflow?.invoices.draft ?? 0})</p>
                <p>Past due ({workflow?.invoices.pastDue ?? 0})</p>
              </div>
            </button>
          </div>
          )}
        </div>
        )}

        {/* Business Performance — desktop only, admin/manager only */}
        {canManageData && (
        <div className="hidden md:block space-y-4">
          <h2 className="text-base font-bold">Business Performance</h2>
          {/* Receivables and Revenue are the two most expensive numbers on this
              screen to get wrong: `$0` here reads as "everybody has paid". */}
          {workflowError ? (
          <QueryErrorState
            variant="inline"
            title="Couldn't load business performance"
            error={workflowError}
            onRetry={() => refetchWorkflow()}
          />
          ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <button onClick={() => navigate("/invoices")} className="rounded-xl p-5 text-left hover:shadow-lg transition-all relative overflow-hidden bg-gradient-to-br from-[hsl(215,65%,28%)] to-[hsl(215,55%,38%)] text-white">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white/90">Receivables</h3>
                <ChevronRight className="h-4 w-4 text-white/40" />
              </div>
              <p className="text-3xl font-bold mt-2">${(workflow?.receivables ?? 0).toLocaleString()}</p>
            </button>
            <button onClick={() => navigate("/reports")} className="rounded-xl p-5 text-left hover:shadow-lg transition-all relative overflow-hidden bg-gradient-to-br from-[hsl(152,58%,35%)] to-[hsl(160,55%,42%)] text-white">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white/90">Revenue</h3>
                <ChevronRight className="h-4 w-4 text-white/40" />
              </div>
              <p className="text-xs text-white/70 mt-1">This month so far</p>
              <p className="text-3xl font-bold mt-1">{formatCurrency(workflow?.revenue ?? 0)}</p>
            </button>
            <button onClick={() => navigate("/pools?status=monthly")} className="rounded-2xl glass-panel p-5 text-left hover:shadow-md hover:border-primary/40 transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
                  <Droplets className="h-4 w-4 text-primary" strokeWidth={2.5} />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Monthly Pools</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground/40 ml-auto" />
              </div>
              <p className="text-3xl font-bold text-foreground tabular-nums">{workflow?.monthlyPools ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">Active monthly service</p>
            </button>
            <button onClick={() => navigate("/pools?tech=unassigned&status=monthly")} className="rounded-2xl glass-panel p-5 text-left hover:shadow-md hover:border-primary/40 transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-[hsl(var(--warning)/0.15)] flex items-center justify-center">
                  <AlertTriangle className="h-4 w-4 text-[hsl(var(--warning))]" strokeWidth={2.5} />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Unassigned</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground/40 ml-auto" />
              </div>
              <p className="text-3xl font-bold text-foreground tabular-nums">{workflow?.monthlyUnassigned ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">Monthly pools w/o tech</p>
            </button>
            <button onClick={() => navigate("/pools?status=non_monthly")} className="rounded-2xl glass-panel p-5 text-left hover:shadow-md hover:border-primary/40 transition-all group">
              <div className="flex items-center gap-2 mb-3">
                <div className="h-8 w-8 rounded-lg bg-gold/15 flex items-center justify-center">
                  <Droplets className="h-4 w-4 text-gold" strokeWidth={2.5} />
                </div>
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Non-Monthly</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground/40 ml-auto" />
              </div>
              <p className="text-3xl font-bold text-foreground tabular-nums">{workflow?.nonMonthlyPools ?? 0}</p>
              <p className="text-xs font-medium text-muted-foreground mt-1">Active non-monthly pools</p>
            </button>
          </div>
          )}
          <WeeklyRouteChanges />
        </div>
        )}

        {/* ========== ROUTE SECTION ========== */}
        <div className="border-t border-border pt-2 md:border-t md:pt-6 space-y-3 md:space-y-4">
          <h2 className="text-base font-bold hidden md:block">Route Overview</h2>

          {/* Day Picker — sticky on mobile */}
          <div className="bg-card rounded-lg border border-border shadow-sm md:relative sticky top-[calc(3.25rem+env(safe-area-inset-top))] z-30">
            <div className="flex items-center px-2 py-2.5 gap-1">
              <button onClick={() => setSelectedDate((d) => addDays(d, -7))} className="p-1.5 rounded-lg hover:bg-muted shrink-0">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <div className="flex justify-around flex-1">
                {weekDays.map((day) => {
                  const isDayToday = isSameDay(day, new Date());
                  const isSelected = isSameDay(day, selectedDate);
                  return (
                    <button
                      key={day.toISOString()}
                      onClick={() => setSelectedDate(day)}
                      className={`flex flex-col items-center px-2.5 py-2 rounded-xl transition-all duration-200 min-w-[42px] ${
                        isSelected
                          ? "pool-gradient text-primary-foreground shadow-md scale-105"
                          : isDayToday
                            ? "text-primary font-bold bg-primary/5 border border-primary/20"
                            : "text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <span className="text-[10px] font-semibold uppercase tracking-wider">{format(day, "EEE")}</span>
                      <span className="text-sm font-extrabold mt-0.5">{format(day, "d")}</span>
                    </button>
                  );
                })}
              </div>
              <button onClick={() => setSelectedDate((d) => addDays(d, 7))} className="p-1.5 rounded-lg hover:bg-muted shrink-0">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Sync status is reported by the real <OfflineBanner /> — a hardcoded
              "All changes are synced!" pill lied whenever the queue was pending. */}

          {/* Summary Bar */}
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-4 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground font-medium">
                <span className="inline-flex h-2 w-2 rounded-full bg-primary animate-pulse-dot" />
                {activeTechs} {activeTechs === 1 ? "tech" : "techs"}
              </span>
              <span className="text-muted-foreground font-medium">{totalStops} stops</span>
              {totalCompleted > 0 && (
                <span className="flex items-center gap-1 text-[hsl(var(--success))] font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {totalCompleted} done
                </span>
              )}
            </div>
            {!loading && totalCompleted === totalStops && totalStops > 0 && (
              <span className="text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--success))] bg-[hsl(var(--success)/0.1)] px-2 py-0.5 rounded-full">
                All Complete
              </span>
            )}
          </div>

          {/* Pool Visits Widget */}
          <div className="rounded-xl border border-border bg-card p-4 card-shadow">
            <div className="flex items-center gap-2 mb-3">
              <Droplets className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-bold">Pool Visits</h3>
            </div>
            <div className="grid grid-cols-3 gap-2">
            {([
              { key: "today" as const, label: format(selectedDate, "EEE, MMM d"), count: visitCounts.today },
              { key: "week" as const, label: "This Week", count: visitCounts.week },
              { key: "unassigned" as const, label: "Unassigned", count: visitCounts.unassigned },
            ]).map(({ key, label, count }) => (
              <button
                key={key}
                onClick={() => {
                  if (key === "unassigned") {
                    navigate("/pools?tech=unassigned");
                  } else {
                    openVisitDrilldown(key);
                  }
                }}
                className="flex flex-col items-center p-3 rounded-lg bg-muted/40 hover:bg-muted/70 transition-colors border border-transparent hover:border-primary/20"
              >
                <span className="text-2xl font-extrabold text-foreground">{count}</span>
                <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mt-0.5">{label}</span>
              </button>
            ))}

            </div>
          </div>

          {/* Visit Drilldown Panel */}
          {visitDrilldown && (
            <div className="rounded-xl border border-border bg-card card-shadow overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
                <div className="flex items-center gap-2">
                  {visitDrilldown === "unassigned" ? <AlertTriangle className="h-4 w-4 text-destructive" /> : <Droplets className="h-4 w-4 text-primary" />}
                  <span className="text-sm font-bold">{visitDrilldownLabel}</span>
                  <Badge variant="secondary" className="text-[10px]">{visitDrilldown === "unassigned" ? unassignedPools.length : visitDrilldownItems.length}</Badge>
                </div>
                <button onClick={() => setVisitDrilldown(null)} className="p-1 rounded-md hover:bg-muted transition-colors">
                  <X className="h-4 w-4 text-muted-foreground" />
                </button>
              </div>
              {visitDrilldownLoading ? (
                <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              ) : visitDrilldown === "unassigned" ? (
                unassignedPools.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">All monthly clients are assigned 🎉</p>
                ) : (
                  <div className="divide-y divide-border max-h-[300px] overflow-y-auto">
                    {unassignedPools.map((pool) => (
                      <button key={pool.id} onClick={() => navigate(`/location/${pool.id}`)} className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 transition-colors">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold truncate">{pool.name}</p>
                          <p className="text-xs text-muted-foreground">{pool.customers?.name} · {pool.address}{pool.city ? `, ${pool.city}` : ""}</p>
                        </div>
                        <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-destructive/10 text-destructive">No Tech</span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground/30 shrink-0" />
                      </button>
                    ))}
                  </div>
                )
              ) : visitDrilldownItems.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No visits scheduled</p>
              ) : (
                <div className="divide-y divide-border max-h-[300px] overflow-y-auto">
                  {visitDrilldownItems.map((visit) => (
                    <button key={visit.id} onClick={() => navigate(`/visit/${visit.id}`)} className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 transition-colors">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold truncate">{visit.locations?.name || "Unknown"}</p>
                        <p className="text-xs text-muted-foreground">
                          {visitTypeLabels[visit.visit_type] || visit.visit_type}
                          {visit.locations?.customers?.name && ` · ${visit.locations.customers.name}`}
                          · {format(new Date(visit.scheduled_date + "T12:00:00"), "MMM d")}
                        </p>
                      </div>
                      <span className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full ${statusColors[visit.status] || "bg-muted text-muted-foreground"}`}>
                        {visit.status.replace("_", " ")}
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted-foreground/30 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Manager/owner operations table — desktop */}
          {canManageData && (
            <div className="hidden md:block pb-6">
              <TodaysOperationsPanel date={selectedDate} />
            </div>
          )}

          {/* Tech Cards */}
          <div className={`space-y-3 pb-24 ${canManageData ? "md:hidden" : ""}`}>
            {loading ? (
              <div className="py-16 flex flex-col items-center gap-3 text-muted-foreground">
                <Loader2 className="h-8 w-8 animate-spin" />
                <p className="text-sm">Loading routes...</p>
              </div>
            ) : techsFailed ? (
              // `techs = []` is the default on failure, and the empty state
              // below tells the operator to pick a different day -- advice that
              // is wrong on a fully booked one.
              <QueryErrorState
                title="Couldn't load today's routes"
                error={techsError}
                onRetry={() => refetchTechs()}
              />
            ) : techs.length === 0 ? (
              <div className="py-16 text-center">
                <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-muted mb-3">
                  <CalendarDays className="h-8 w-8 text-muted-foreground/50" />
                </div>
                <p className="text-sm font-medium text-muted-foreground">No routes scheduled</p>
                <p className="text-xs text-muted-foreground/70 mt-1">Try selecting a different day</p>
              </div>
            ) : (
              techs.map((tech) => (
                <TechCard
                  key={tech.user_id}
                  name={tech.full_name}
                  completed={tech.completed}
                  total={tech.total}
                  startTime={tech.startTime}
                  endTime={tech.endTime}
                  photoCount={tech.photoCount}
                  visitCount={tech.visitCount}
                  jobCount={tech.jobCount}
                  requestCount={tech.requestCount}
                  onClick={() => navigate(`/route/${tech.user_id}/${dateStr}`)}
                />
              ))
            )}
          </div>

          {/* Today's Appointments — desktop only */}
          <div className="hidden md:block space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Today's Appointments</h2>
              <Button variant="outline" size="sm" className="text-xs" onClick={() => navigate("/schedule")}>
                View Schedule
              </Button>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {[
                { label: "Total", value: apptStats.total },
                { label: "Active", value: apptStats.active },
                { label: "Completed", value: apptStats.completed },
                { label: "Overdue", value: apptStats.overdue },
                { label: "Remaining", value: apptStats.remaining },
              ].map((s) => (
                <div key={s.label} className="rounded-lg border border-border bg-card p-3 text-center">
                  <p className="text-xl font-bold">{s.value}</p>
                  <p className="text-[10px] text-muted-foreground font-medium uppercase tracking-wider mt-0.5">{s.label}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
