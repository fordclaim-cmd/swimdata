import { supabase } from "@/integrations/supabase/client";
import { getDayName } from "@/lib/pool-data";

export type LocationSchedule = {
  days: number[];
  techIds: string[];
};

/** Active (non-expired) route assignments grouped by property. */
export async function fetchLocationSchedules(propertyIds?: string[]): Promise<Record<string, LocationSchedule>> {
  const today = new Date().toISOString().slice(0, 10);
  let q = supabase
    .from("route_assignments")
    .select("property_id, agent_id, day_of_week, end_date, active")
    .eq("active", true)
    .or(`end_date.is.null,end_date.gte.${today}`);
  if (propertyIds && propertyIds.length) q = q.in("property_id", propertyIds);
  const { data } = await q;
  const map: Record<string, LocationSchedule> = {};
  for (const r of data || []) {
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
