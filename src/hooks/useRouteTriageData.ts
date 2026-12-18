import { useQuery } from "@tanstack/react-query";
import { endOfWeek, startOfWeek, subDays } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { parseDateOnly, toDateOnlyString } from "@/lib/date-only";
import { paginateAll } from "@/lib/paginate";
import { isMissedVisit } from "@/lib/visit-status";

export const TRIAGE_LOOKBACK_DAYS = 14;

const WEEK_OPTIONS = { weekStartsOn: 1 as const };
const LIVE_VISIT_STATUSES = new Set(["scheduled", "in_progress", "completed"]);

export interface UnroutedPoolItem {
  locationId: string;
  customerName: string;
  poolName: string;
  address: string;
  lastTechId: string | null;
  lastDay: number | null;
}

export interface MissedStopItem {
  id: string;
  locationId: string;
  agentId: string | null;
  scheduledDate: string;
  customerName: string;
  poolName: string;
  address: string;
}

export interface RouteTriageData {
  unrouted: UnroutedPoolItem[];
  missed: MissedStopItem[];
  reassignedCount: number;
}

interface MonthlyLocationRow {
  id: string | null;
  name: string | null;
  address: string | null;
  city: string | null;
  day_of_week: number | null;
  assigned_agent_id: string | null;
  customers: { name: string | null } | null;
}

interface RoutedAssignmentRow {
  id: string;
  property_id: string;
  end_date: string | null;
}

interface MissedVisitRow {
  id: string;
  property_id: string;
  agent_id: string | null;
  status: string;
  scheduled_date: string;
  locations: {
    name: string | null;
    address: string | null;
    city: string | null;
    customers: { name: string | null } | null;
  } | null;
}

interface CoverageVisitRow {
  id: string;
  property_id: string;
  scheduled_date: string;
  status: string;
  created_at: string;
}

function weekBounds(dateOnly: string): { start: string; end: string } {
  const d = parseDateOnly(dateOnly);
  return {
    start: toDateOnlyString(startOfWeek(d, WEEK_OPTIONS)),
    end: toDateOnlyString(endOfWeek(d, WEEK_OPTIONS)),
  };
}

function isReassignedSameWeek(missed: MissedVisitRow, coverage: CoverageVisitRow[]): boolean {
  const missedDay = String(missed.scheduled_date).slice(0, 10);
  if (!missedDay || !missed.property_id) return false;
  const { end } = weekBounds(missedDay);

  return coverage.some((c) => {
    if (c.id === missed.id) return false;
    if (c.property_id !== missed.property_id) return false;
    if (!LIVE_VISIT_STATUSES.has(c.status)) return false;

    const cDay = String(c.scheduled_date).slice(0, 10);
    if (!cDay || cDay <= missedDay || cDay > end) return false;

    if (!c.created_at) return false;
    return toDateOnlyString(new Date(c.created_at)) >= missedDay;
  });
}

async function fetchMissedVisits(lookbackFrom: string, today: string): Promise<MissedVisitRow[]> {
  const { data, error } = await supabase
    .from("visits")
    .select("id, property_id, agent_id, status, scheduled_date, locations(name, address, city, customers(name))")
    .gte("scheduled_date", lookbackFrom)
    .lt("scheduled_date", today)
    .in("status", ["scheduled", "in_progress"])
    .order("scheduled_date", { ascending: false })
    .limit(1000);
  if (error) throw error;
  return (data ?? []) as unknown as MissedVisitRow[];
}

export async function fetchRouteTriageData(): Promise<RouteTriageData> {
  const today = toDateOnlyString(new Date());
  const lookbackFrom = toDateOnlyString(subDays(new Date(), TRIAGE_LOOKBACK_DAYS));

  const [monthlyLocs, currentAssignments, rawMissedRows] = await Promise.all([
    paginateAll<MonthlyLocationRow>((from, to) =>
      supabase
        .from("locations")
        .select("id, name, address, city, day_of_week, assigned_agent_id, customers(name)")
        .eq("active", true)
        .eq("monthly_service_client", true)
        .order("address")
        .order("id")
        .range(from, to),
    ),
    paginateAll<RoutedAssignmentRow>((from, to) =>
      supabase
        .from("route_assignments")
        .select("id, property_id, end_date")
        .eq("active", true)
        .order("id")
        .range(from, to),
    ),
    fetchMissedVisits(lookbackFrom, today),
  ]);

  // 1) Active monthly pools with no current route_assignment row.
  // A route that starts later or has not ended yet still counts as routed.
  const routedIds = new Set(
    currentAssignments
      .filter((r) => !r.end_date || r.end_date >= today)
      .map((r) => r.property_id),
  );
  const unrouted: UnroutedPoolItem[] = [];
  for (const loc of monthlyLocs) {
    if (!loc.id || routedIds.has(loc.id)) continue;
    unrouted.push({
      locationId: loc.id,
      customerName: loc.customers?.name || loc.name || "Unnamed Client",
      poolName: loc.name || "Pool",
      address: [loc.address, loc.city].filter(Boolean).join(", "),
      lastTechId: loc.assigned_agent_id ?? null,
      lastDay: typeof loc.day_of_week === "number" ? loc.day_of_week : null,
    });
  }

  // 2) Missed / incomplete scheduled visits in the last 14 days minus stops
  //    already re-booked later in the same Mon–Sun week.
  const rawMissed = rawMissedRows.filter((v) => isMissedVisit(v));
  let filteredMissed = rawMissed;
  let reassignedCount = 0;

  if (rawMissed.length > 0) {
    const propIds = [...new Set(rawMissed.map((v) => v.property_id).filter(Boolean))];
    if (propIds.length > 0) {
      const weeks = rawMissed.map((v) => weekBounds(String(v.scheduled_date).slice(0, 10)));
      const weekStart = weeks.map((w) => w.start).sort()[0];
      const weekEnd = weeks.map((w) => w.end).sort().slice(-1)[0];

      const { data: coverage, error: covErr } = await supabase
        .from("visits")
        .select("id, property_id, scheduled_date, status, created_at")
        .in("property_id", propIds)
        .gte("scheduled_date", weekStart)
        .lte("scheduled_date", weekEnd)
        .in("status", ["scheduled", "in_progress", "completed"])
        .limit(3000);
      if (covErr) throw covErr;

      const byProp = new Map<string, CoverageVisitRow[]>();
      for (const row of (coverage ?? []) as CoverageVisitRow[]) {
        const list = byProp.get(row.property_id) ?? [];
        list.push(row);
        byProp.set(row.property_id, list);
      }

      filteredMissed = rawMissed.filter(
        (m) => !isReassignedSameWeek(m, byProp.get(m.property_id) ?? []),
      );
      reassignedCount = rawMissed.length - filteredMissed.length;
    }
  }

  const missed: MissedStopItem[] = filteredMissed.map((v) => ({
    id: v.id,
    locationId: v.property_id,
    agentId: v.agent_id ?? null,
    scheduledDate: String(v.scheduled_date).slice(0, 10),
    customerName: v.locations?.customers?.name || v.locations?.name || "Unnamed Client",
    poolName: v.locations?.name || "Pool",
    address: [v.locations?.address, v.locations?.city].filter(Boolean).join(", "),
  }));

  return {
    unrouted,
    missed,
    reassignedCount,
  };
}

export function useRouteTriageData(enabled: boolean) {
  return useQuery<RouteTriageData>({
    queryKey: ["routes-triage-readonly", "v1"],
    queryFn: fetchRouteTriageData,
    enabled,
    staleTime: 2 * 60 * 1000,
  });
}
