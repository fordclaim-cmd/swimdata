/**
 * Warms the offline cache with the CURRENT WEEK's routes + stops for a tech
 * as soon as the app opens (and again on resume / when connectivity returns).
 *
 * It writes into the exact same cache keys the route screens read, so once
 * this has run the tech can go fully offline (airplane mode) and still open:
 *   - /my-routes            (today's list)
 *   - /route/:techId/:date  (any day of the current week)
 *   - /visit/:id            (each stop's detail page — where photos are taken)
 *
 * Photo uploads while offline are already durable via the photo outbox.
 */
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { cacheSet } from "@/lib/offline-cache";
import { cacheVisitDetail } from "@/lib/offline-route-cache";
import { VISIT_TYPE_LABELS } from "@/lib/pool-data";
import { fetchRouteTechs } from "@/lib/route-techs";
import { LOCATION_EMBED, LOCATION_EMBED_NOTES, resolveLocationNames } from "@/lib/location-embed";

/**
 * v7 -> v8 retires every cache entry written before the `deleted_at` fences
 * below existed.
 *
 * Re-warming alone does NOT cover it. This warm only rewrites the CURRENT
 * week's keys, and `tech-route-*` is read for any date with a seven-day TTL
 * (src/pages/TechRouteDetail.tsx), so a `tech-route-v7-<tech>-<last week>`
 * entry written before the fix is never overwritten and keeps serving trashed
 * jobs until it ages out. Changing the key orphans it on the first load
 * instead.
 *
 * This constant is duplicated, by value, in src/pages/TechRouteDetail.tsx and
 * src/pages/RouteDashboard.tsx, which read and write the same keys. All three
 * must move together — bumping a subset points the readers at keys nothing
 * writes and silently kills offline mode.
 */
const ROUTE_CACHE_VERSION = "v8";
const MIN_INTERVAL_MS = 10 * 60 * 1000; // don't re-warm more than every 10 min
const TODAY_INTERVAL_MS = 60 * 1000; // today's route may re-warm much more often

/** One lock per scope ("tech-week", "tech-today", ...) so the fast today-only
 *  pass never blocks (or gets blocked by) the slower whole-week pass. */
const locks: Record<string, { last: number; p: Promise<void> | null }> = {};
function lockFor(scope: string) {
  return (locks[scope] ||= { last: 0, p: null });
}

/**
 * paginateAll wearing the { data, error } shape the callers below already
 * branch on, so a failed warm still leaves the previous offline cache alone
 * instead of overwriting a good week with a partial one.
 *
 * Everything here is ordered by id and nothing else. PostgREST caps a response
 * at 1000 rows, and these reads used to sort by route_order — which is 1..n per
 * tech per day, so a week's rows interleave and the cut lands on whichever
 * techs have the longest days, not on a tail. Order is irrelevant to the
 * result: every consumer below re-sorts by (route_order, id) per date. Paging
 * only needs the sort key to be unique.
 */
async function pagedRows<T = any>(
  make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  concurrency = 4,
): Promise<{ data: T[] | null; error: any }> {
  try {
    return { data: await paginateAll<T>(make, 1000, 50000, concurrency), error: null };
  } catch (error) {
    return { data: null, error };
  }
}

function iso(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Monday → Sunday of the week containing `ref`. */
export function currentWeekDates(ref = new Date()): string[] {
  const start = new Date(ref);
  const dow = start.getDay(); // 0 = Sun
  start.setDate(start.getDate() - (dow === 0 ? 6 : dow - 1));
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return iso(d);
  });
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
  jobType?: string;
  visitType?: string;
  jobId?: string;
  gpsVerified?: boolean | null;
  noPhoto?: boolean;
  lat?: number | null;
  lng?: number | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  gate_code?: string | null;
  notes?: string | null;
  description?: string | null;
}

export async function prefetchCurrentWeekRoutes(
  techId: string | null | undefined,
  opts?: { force?: boolean; dates?: string[]; scope?: string; minIntervalMs?: number },
) {
  if (!techId) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const lock = lockFor(opts?.scope ?? "tech-week");
  if (!opts?.force && Date.now() - lock.last < (opts?.minIntervalMs ?? MIN_INTERVAL_MS)) return;
  if (lock.p) return lock.p;

  lock.p = (async () => {
    const dates = opts?.dates ?? currentWeekDates();
    const from = dates[0];
    const to = dates[dates.length - 1];

    const [profileRes, visitsRes, jobsRes, requestsRes] = await Promise.all([
      supabase.from("profiles").select("full_name").eq("user_id", techId).maybeSingle(),
      // One tech's week fits in a page today (756 stops for the busiest tech
      // here), so all three of these page sequentially: the second request only
      // happens once the first comes back full, and a speculative one costs a
      // phone on cellular for nothing.
      pagedRows(
        (rFrom, rTo) =>
          supabase
            .from("visits")
            // Keeps the `locations` view on purpose. These rows go straight into
            // cacheVisitDetail, and the offline visit page reads pool_size and
            // assigned_agent_id — both produced only by the view's laterals.
            .select("*, locations(*, customers(*))")
            .eq("agent_id", techId)
            .gte("scheduled_date", from)
            .lte("scheduled_date", to)
            .order("id")
            .range(rFrom, rTo),
        1,
      ),
      pagedRows(
        (rFrom, rTo) =>
          // `jobs` is soft-deleted, and this read goes STRAIGHT into the
          // offline cache that MyRoutes and TechRouteDetail read back verbatim.
          // Unfenced, trashing a job does not remove it from a phone that has
          // already synced — fencing only the readers would be undone here on
          // the next warm.
          supabase
            .from("jobs")
            .select("*, customers(name), " + LOCATION_EMBED_NOTES)
            .is("deleted_at", null)
            .eq("assigned_agent_id", techId)
            .gte("scheduled_date", from)
            .lte("scheduled_date", to)
            .in("status", ["unscheduled", "scheduled", "in_progress", "complete"])
            .order("id")
            .range(rFrom, rTo),
        1,
      ),
      pagedRows(
        (rFrom, rTo) =>
          supabase
            .from("work_orders")
            .select("id, title, description, work_order_type, status, updated_at, scheduled_date, scheduled_time, route_order, property_id, customers(name), " + LOCATION_EMBED_NOTES)
            .eq("assigned_to", techId)
            .gte("scheduled_date", from)
            .lte("scheduled_date", to)
            .not("status", "in", "(closed,cancelled)")
            .order("id")
            .range(rFrom, rTo),
        1,
      ),
    ]);

    if (visitsRes.error) return; // leave any previous cache intact

    // The job/work-order embeds read `properties`, whose `name` is the raw
    // nickname. Fold the street line back in once, in place, before either of
    // the two passes below reads these rows.
    if (!jobsRes.error) resolveLocationNames(jobsRes.data || []);
    if (!requestsRes.error) resolveLocationNames(requestsRes.data || []);

    const techName = profileRes.data?.full_name || "Technician";
    const visits = (visitsRes.data || []) as any[];
    visits.forEach(cacheVisitDetail);

    const byDate: Record<string, RouteStop[]> = {};
    const push = (date: string | null, stop: RouteStop) => {
      if (!date) return;
      (byDate[date] ||= []).push(stop);
    };

    visits.forEach((v: any) =>
      push(v.scheduled_date, {
        id: v.id,
        locationName: v.locations?.customers?.name || v.locations?.name || "Unknown",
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
        noPhoto: !!v.no_photo_confirmed,
        lat: v.locations?.lat ?? null,
        lng: v.locations?.lng ?? null,
        city: v.locations?.city ?? null,
        state: v.locations?.state ?? null,
        zip: v.locations?.zip ?? null,
        gate_code: v.locations?.gate_code ?? null,
        notes: v.locations?.notes ?? null,
      }),
    );

    (jobsRes.error ? [] : jobsRes.data || []).forEach((j: any) =>
      push(j.scheduled_date, {
        id: j.id,
        locationName: j.customers?.name || j.locations?.customers?.name || j.locations?.name || j.title,
        address: j.locations?.address || "",
        status: j.status === "complete" ? "completed" : j.status,
        locationId: j.property_id || "",
        routeOrder: j.route_order ?? 9999,
        startedAt: null,
        completedAt: j.completed_at,
        scheduledTime: j.scheduled_time,
        isJob: true,
        jobType: VISIT_TYPE_LABELS[j.job_type] || j.job_type,
        lat: j.locations?.lat ?? null,
        lng: j.locations?.lng ?? null,
        city: j.locations?.city ?? null,
        state: j.locations?.state ?? null,
        zip: j.locations?.zip ?? null,
        gate_code: j.locations?.gate_code ?? null,
        notes: j.locations?.notes ?? null,
      }),
    );

    (requestsRes.error ? [] : requestsRes.data || []).forEach((r: any) =>
      push(r.scheduled_date, {
        id: r.id,
        locationName: r.customers?.name || r.locations?.customers?.name || r.locations?.name || r.title || "Work Order",
        address: r.locations?.address || "",
        status: r.status === "assessment_complete" || r.status === "converted" ? "completed" : r.status,
        locationId: r.property_id || "",
        routeOrder: r.route_order ?? 9998,
        startedAt: null,
        completedAt: r.status === "assessment_complete" || r.status === "converted" ? r.updated_at ?? null : null,
        scheduledTime: r.scheduled_time,
        isJob: false,
        isRequest: true,
        requestType: r.work_order_type,
        description: r.description ?? null,
        lat: r.locations?.lat ?? null,
        lng: r.locations?.lng ?? null,
        city: r.locations?.city ?? null,
        state: r.locations?.state ?? null,
        zip: r.locations?.zip ?? null,
        gate_code: r.locations?.gate_code ?? null,
        notes: r.locations?.notes ?? null,
      }),
    );

    for (const date of dates) {
      const stops = (byDate[date] || []).sort(
        (a, b) => a.routeOrder - b.routeOrder || String(a.id).localeCompare(String(b.id)),
      );
      cacheSet(`tech-route-${ROUTE_CACHE_VERSION}-${techId}-${date}`, { techName, stops }, techId);
    }

    // MyRoutes "today" list reads its own key. Cancelled visits are left out,
    // as MyRoutes' online read leaves them out, so going offline does not put
    // a trashed job's or a moved route's stops back on the day.
    const today = iso(new Date());
    if (dates.includes(today)) {
      cacheSet(
        `my-routes-today-visits-${today}`,
        visits.filter((v) => v.scheduled_date === today && v.status !== "cancelled"),
        techId,
      );

      // MyRoutes reads jobs/work orders separately from visits. Previously those
      // vanished offline even though the full route-detail cache contained them.
      const todayExtras = [
        ...(jobsRes.error ? [] : jobsRes.data || []).filter((j: any) => j.scheduled_date === today).map((j: any) => ({
          id: j.id,
          kind: "job" as const,
          title: j.title ?? null,
          scheduled_time: j.scheduled_time ?? null,
          locationName: j.customers?.name || j.locations?.customers?.name || j.locations?.name || j.title || "Job",
          address: j.locations?.address || "",
          badge: j.job_type || "Job",
          status: j.status === "complete" ? "completed" : j.status,
          route_order: j.route_order ?? 9999,
        })),
        ...(requestsRes.error ? [] : requestsRes.data || []).filter((r: any) => r.scheduled_date === today).map((r: any) => ({
          id: r.id,
          kind: "request" as const,
          title: r.title ?? null,
          scheduled_time: r.scheduled_time ?? null,
          locationName: r.customers?.name || r.locations?.customers?.name || r.locations?.name || r.title || "Work Order",
          address: r.locations?.address || "",
          badge: r.work_order_type || "Work Order",
          description: r.description ?? null,
          status: r.status,
          route_order: r.route_order ?? 9998,
        })),
      ];
      cacheSet(`my-routes-today-extras-${today}`, todayExtras, techId);
    }

    lock.last = Date.now();
  })()
    .catch(() => {})
    .finally(() => {
      lock.p = null;
    });

  return lock.p;
}

/** Today's own route + stops only — the fastest possible warm on app open. */
export function prefetchTodayRoute(techId: string | null | undefined, opts?: { force?: boolean }) {
  return prefetchCurrentWeekRoutes(techId, {
    ...opts,
    dates: [iso(new Date())],
    scope: "tech-today",
    minIntervalMs: TODAY_INTERVAL_MS,
  });
}

/**
 * Saves the manager/admin all-technician dashboard for every day this week.
 * The normal tech prewarm is intentionally user-scoped, so without this cache
 * the dashboard had no offline data even though individual route pages did.
 */
export async function prefetchCurrentWeekDashboard(
  userId: string | null | undefined,
  opts?: { force?: boolean; dates?: string[]; scope?: string; minIntervalMs?: number },
) {
  if (!userId) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const lock = lockFor(opts?.scope ?? "dash-week");
  if (!opts?.force && Date.now() - lock.last < (opts?.minIntervalMs ?? MIN_INTERVAL_MS)) return;
  if (lock.p) return lock.p;

  lock.p = (async () => {
    const allDates = opts?.dates ?? currentWeekDates();
    const todayStr = iso(new Date());
    // Write today first: on a phone the whole week can exceed the storage
    // quota, and whatever lands first is what survives.
    const dates = [...allDates].sort((a, b) => (a === todayStr ? -1 : b === todayStr ? 1 : a.localeCompare(b)));
    const from = allDates[0];
    const to = allDates[allDates.length - 1];
    const [techsResult, visitsRes, jobsRes, requestsRes] = await Promise.all([
      fetchRouteTechs(true).catch(() => []),
      // Every tech's week, so this is the read the 1000-row cap actually bites:
      // 1201 rows this week, and the 201 it dropped all came off the tails of
      // one technician's five longest days.
      pagedRows((rFrom, rTo) =>
        supabase
          .from("visits")
          .select("id,agent_id,property_id,route_assignment_id,scheduled_date,scheduled_time,status,visit_type,notes,skip_reason,missed_reason,route_order,started_at,completed_at,no_photo_confirmed,created_at,created_by," + LOCATION_EMBED)
          .gte("scheduled_date", from)
          .lte("scheduled_date", to)
          .neq("status", "cancelled")
          .order("id")
          .range(rFrom, rTo),
      ),
      pagedRows(
        (rFrom, rTo) =>
          // Same soft-delete fence as the per-tech warm above, over every
          // technician: this feeds the `route-dash-*-day-*` cache the
          // dispatcher board reads back.
          supabase
            .from("jobs")
            .select("*, customers(name, address, city, state, zip), " + LOCATION_EMBED)
            .is("deleted_at", null)
            .gte("scheduled_date", from)
            .lte("scheduled_date", to)
            .in("status", ["unscheduled", "scheduled", "in_progress", "complete"])
            .order("id")
            .range(rFrom, rTo),
        1,
      ),
      pagedRows(
        (rFrom, rTo) =>
          supabase
            .from("work_orders")
            .select("id, title, work_order_type, status, scheduled_date, scheduled_time, route_order, property_id, assigned_to, description, location_override, customers(name, address, city, state, zip), " + LOCATION_EMBED)
            .gte("scheduled_date", from)
            .lte("scheduled_date", to)
            .not("status", "in", "(closed,cancelled)")
            .not("assigned_to", "is", null)
            .order("id")
            .range(rFrom, rTo),
        1,
      ),
    ]);

    if (visitsRes.error) return;
    // Same fold-in as above: these three feed the day-board cache directly.
    resolveLocationNames(visitsRes.data || []);
    if (!jobsRes.error) resolveLocationNames(jobsRes.data || []);
    if (!requestsRes.error) resolveLocationNames(requestsRes.data || []);
    if (techsResult.length > 0) cacheSet(`route-dash-${ROUTE_CACHE_VERSION}-techs-all`, techsResult);

    for (const date of dates) {
      const visits = ((visitsRes.data || []) as any[]).filter((v) => v.scheduled_date === date);
      const jobs = (jobsRes.error ? [] : (jobsRes.data || []) as any[])
        .filter((j) => j.scheduled_date === date)
        .map((j) => ({
          id: `job-${j.id}`,
          agent_id: j.assigned_agent_id || "",
          property_id: j.property_id || "",
          scheduled_date: j.scheduled_date,
          scheduled_time: j.scheduled_time,
          status: j.status === "unscheduled" ? "scheduled" : j.status === "complete" ? "completed" : j.status,
          visit_type: j.job_type,
          route_order: j.route_order ?? 9999,
          notes: j.notes,
          locations: j.locations,
          _isJob: true,
          _jobTitle: j.title,
          _customerName: j.customers?.name || j.locations?.customers?.name || null,
        }));
      const requests = (requestsRes.error ? [] : (requestsRes.data || []) as any[])
        .filter((r) => r.scheduled_date === date)
        .map((r) => ({
          id: `request-${r.id}`,
          agent_id: r.assigned_to || "",
          property_id: r.property_id || "",
          scheduled_date: r.scheduled_date,
          scheduled_time: r.scheduled_time,
          status: r.status === "new" ? "scheduled" : r.status === "assessment_complete" || r.status === "converted" ? "completed" : r.status,
          visit_type: r.work_order_type || "service_call",
          route_order: r.route_order ?? 9998,
          notes: r.description || null,
          locations: r.locations,
          _isRequest: true,
          _requestTitle: r.title,
          _requestDescription: r.description || null,
          _customerName: r.customers?.name || r.locations?.customers?.name || null,
        }));
      const combined = [...visits, ...jobs, ...requests].sort(
        (a, b) => (a.route_order ?? 9999) - (b.route_order ?? 9999) || String(a.id).localeCompare(String(b.id)),
      );
      cacheSet(`route-dash-${ROUTE_CACHE_VERSION}-day-${date}-visible-${userId}`, combined);
    }
    lock.last = Date.now();
  })().catch(() => {}).finally(() => { lock.p = null; });

  return lock.p;
}

/** Every technician's route for TODAY only — warmed first for managers/admins. */
export function prefetchTodayDashboard(userId: string | null | undefined, opts?: { force?: boolean }) {
  return prefetchCurrentWeekDashboard(userId, {
    ...opts,
    dates: [iso(new Date())],
    scope: "dash-today",
    minIntervalMs: TODAY_INTERVAL_MS,
  });
}
