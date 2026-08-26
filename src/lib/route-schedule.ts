import { supabase } from "@/integrations/supabase/client";
import { getDayName } from "@/lib/pool-data";
import { paginateAll } from "@/lib/paginate";

export type LocationSchedule = {
  days: number[];
  techIds: string[];
};

/**
 * How many property ids to put in one `in.(...)` filter. PostgREST takes the
 * filter in the query string, and a uuid costs ~40 characters once encoded, so
 * a few hundred ids is already a URL long enough for a proxy to reject.
 */
const ID_CHUNK = 200;

/**
 * Active (non-expired) route assignments grouped by property.
 *
 * Called with no ids this reads every assignment in the tenant, which is more
 * than one PostgREST response holds: unpaged it returned 1000 of 1469 rows,
 * covering 844 of the 1194 properties that actually have a schedule, and the
 * other 350 rendered as if they had none. Nothing failed and nothing warned --
 * a pool on a route simply showed a blank service day.
 */
export async function fetchLocationSchedules(propertyIds?: string[]): Promise<Record<string, LocationSchedule>> {
  const today = new Date().toISOString().slice(0, 10);

  const fetchChunk = (ids?: string[]) =>
    paginateAll<any>((from, to) => {
      let q = supabase
        .from("route_assignments")
        .select("property_id, agent_id, day_of_week, end_date, active")
        .eq("active", true)
        .or(`end_date.is.null,end_date.gte.${today}`)
        // Unique key, so pages can neither repeat nor skip an assignment.
        .order("id", { ascending: true })
        .range(from, to);
      if (ids) q = q.in("property_id", ids);
      return q;
    });

  let rows: any[];
  if (propertyIds && propertyIds.length) {
    const chunks: string[][] = [];
    for (let i = 0; i < propertyIds.length; i += ID_CHUNK) chunks.push(propertyIds.slice(i, i + ID_CHUNK));
    rows = (await Promise.all(chunks.map(fetchChunk))).flat();
  } else {
    rows = await fetchChunk();
  }

  const map: Record<string, LocationSchedule> = {};
  for (const r of rows) {
    if (!r.property_id) continue;
    const entry = (map[r.property_id] ||= { days: [], techIds: [] });
    if (typeof r.day_of_week === "number" && !entry.days.includes(r.day_of_week)) entry.days.push(r.day_of_week);
    if (r.agent_id && !entry.techIds.includes(r.agent_id)) entry.techIds.push(r.agent_id);
  }
  for (const k of Object.keys(map)) map[k].days.sort((a, b) => a - b);
  return map;
}

export function formatDays(days: number[] | undefined, fallbackDay?: number | null): string {
  const list = days && days.length ? days : (typeof fallbackDay === "number" ? [fallbackDay] : []);
  if (!list.length) return "—";
  return list.map((d) => (getDayName(d) || "").slice(0, 3)).filter(Boolean).join(", ");
}

export function formatTechs(techIds: string[] | undefined, nameOf: (id: string) => string, fallbackName?: string | null): string {
  if (techIds && techIds.length) {
    const names = [...new Set(techIds.map(nameOf).filter(Boolean))];
    if (names.length) return names.join(", ");
  }
  return fallbackName || "Unassigned";
}
