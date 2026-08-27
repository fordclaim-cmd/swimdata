import { supabase } from "@/integrations/supabase/client";

// A route is a single ordered list of three different row types. Visits, jobs and
// requests all carry their own `route_order` column, so one reorder has to fan out
// to three tables — this module is the only place that knows how.

export type RouteStopKind = "visit" | "job" | "request";

export interface RouteStopOrder {
  kind: RouteStopKind;
  /** The real row id — never a prefixed pseudo-id. Use parseRouteStopId() first. */
  id: string;
  order: number;
}

export interface PersistRouteOrderOptions {
  /** Scopes every write so a stale list can't renumber another tech's day. */
  agentId?: string | null;
  /** yyyy-MM-dd. Also required for the future-visit propagation below. */
  date?: string | null;
  /**
   * Push each reordered visit's new position onto its route_assignment and onto
   * that assignment's already-materialized future visits. Without this the
   * dispatcher's change appears to snap back, because future visits (and any
   * visit auto-created later from the assignment) keep the old order.
   */
  propagateToFutureVisits?: boolean;
}

export interface PersistRouteOrderResult {
  ok: boolean;
  error: { message: string } | null;
  /** How many route_assignments had their template order rewritten. */
  propagatedAssignments: number;
}

// The stop KIND is still called "request" throughout the UI, but the table it
// lives in was renamed to work_orders. Reordering a request stop was writing to
// a relation that does not exist (PGRST205 on every drag), which real tsc
// reported as TS2769 — and the repo's typecheck script pointed at a tsconfig
// with `"files": []`, so nothing was ever checked and the error stayed hidden.
const TABLE_BY_KIND: Record<RouteStopKind, "visits" | "jobs" | "work_orders"> = {
  visit: "visits",
  job: "jobs",
  request: "work_orders",
};

// Each table names the assigned technician differently.
const AGENT_COLUMN_BY_KIND: Record<RouteStopKind, string> = {
  visit: "agent_id",
  job: "assigned_agent_id",
  request: "assigned_to",
};

/**
 * RouteDashboard renders jobs/requests as pseudo-visits with prefixed ids
 * ("job-<uuid>"). Turn any of those back into a real {kind, id}.
 */
export function parseRouteStopId(rawId: string): { kind: RouteStopKind; id: string } {
  const id = String(rawId);
  if (id.startsWith("job-")) return { kind: "job", id: id.slice(4) };
  if (id.startsWith("request-")) return { kind: "request", id: id.slice(8) };
  return { kind: "visit", id };
}

/** Prefix a real row id the way RouteDashboard's pseudo-visit list expects it. */
export function routeStopId(kind: RouteStopKind, id: string): string {
  return kind === "job" ? `job-${id}` : kind === "request" ? `request-${id}` : id;
}

/** Build the stop list from an already-reordered array of anything id-shaped. */
export function toRouteStopOrders(ids: string[]): RouteStopOrder[] {
  return ids.map((rawId, index) => {
    const { kind, id } = parseRouteStopId(rawId);
    return { kind, id, order: index };
  });
}

/**
 * Persist a reordered route. Writes `route_order` on visits, jobs and requests,
 * then (by default) propagates each visit's new position to its route assignment
 * and that assignment's future visits.
 */
export async function persistRouteOrder(
  stops: RouteStopOrder[],
  options: PersistRouteOrderOptions = {},
): Promise<PersistRouteOrderResult> {
  const { agentId = null, date = null, propagateToFutureVisits = true } = options;
  if (stops.length === 0) return { ok: true, error: null, propagatedAssignments: 0 };

  const writes = stops.map((stop) => {
    // Cast: route_order exists on all three tables but the generated types
    // predate the jobs/requests columns.
    let query: any = (supabase.from(TABLE_BY_KIND[stop.kind]) as any)
      .update({ route_order: stop.order })
      .eq("id", stop.id);
    if (agentId) query = query.eq(AGENT_COLUMN_BY_KIND[stop.kind], agentId);
    if (date) query = query.eq("scheduled_date", date);
    return query as PromiseLike<{ error: { message: string } | null }>;
  });

  const results = await Promise.all(writes);
  const failed = results.find((r) => r?.error);
  if (failed?.error) {
    return { ok: false, error: failed.error, propagatedAssignments: 0 };
  }

  let propagatedAssignments = 0;
  if (propagateToFutureVisits && date) {
    propagatedAssignments = await propagateAssignmentOrder(stops, date);
  }

  return { ok: true, error: null, propagatedAssignments };
}

async function propagateAssignmentOrder(stops: RouteStopOrder[], date: string): Promise<number> {
  const visitStops = stops.filter((s) => s.kind === "visit");
  if (visitStops.length === 0) return 0;

  const { data, error } = await supabase
    .from("visits")
    .select("id, route_assignment_id")
    .in("id", visitStops.map((s) => s.id));
  if (error || !data) return 0;

  const orderById = new Map(visitStops.map((s) => [s.id, s.order]));
  const orderByAssignment = new Map<string, number>();
  for (const row of data as { id: string; route_assignment_id: string | null }[]) {
    if (!row.route_assignment_id) continue;
    const order = orderById.get(row.id);
    if (order === undefined) continue;
    orderByAssignment.set(row.route_assignment_id, order);
  }
  if (orderByAssignment.size === 0) return 0;

  const writes: PromiseLike<unknown>[] = [];
  for (const [assignmentId, order] of orderByAssignment) {
    // The assignment is the template new visits are materialized from.
    writes.push(
      supabase.from("route_assignments").update({ route_order: order }).eq("id", assignmentId),
    );
    // Visits already generated for later dates would otherwise keep the old order.
    // Completed rows are left alone — their position is history, not a plan.
    writes.push(
      supabase
        .from("visits")
        .update({ route_order: order })
        .eq("route_assignment_id", assignmentId)
        .gt("scheduled_date", date)
        .neq("status", "completed"),
    );
  }
  await Promise.all(writes);
  return orderByAssignment.size;
}

/** Stable ordering for a mixed stop list; unordered rows sink to the bottom. */
export function compareRouteOrder(
  a: { route_order?: number | null },
  b: { route_order?: number | null },
): number {
  return (a.route_order ?? 9999) - (b.route_order ?? 9999);
}
