import { supabase } from "@/integrations/supabase/client";

export type RouteTech = { user_id: string; full_name: string; agent_type?: string | null };

/**
 * Returns profiles that should appear in route pickers:
 * agent_type='technician' OR anyone currently holding an active route assignment.
 * Office/admin profiles with no active routes are excluded.
 */
export async function fetchRouteTechs(withAgentType = false): Promise<RouteTech[]> {
  const cols = withAgentType ? "user_id, full_name, agent_type" : "user_id, full_name";
  const [techRes, raRes] = await Promise.all([
    supabase.from("profiles").select(cols).eq("agent_type", "technician"),
    supabase.from("route_assignments").select("agent_id").eq("active", true),
  ]);

  const map = new Map<string, RouteTech>();
  for (const p of (techRes.data as any[]) || []) {
    if (p?.user_id) map.set(p.user_id, p as RouteTech);
  }

  const extraIds = Array.from(
    new Set(
      ((raRes.data as any[]) || [])
        .map((r) => r.agent_id)
        .filter((id): id is string => !!id && !map.has(id))
    )
  );

  if (extraIds.length > 0) {
    const { data: extras } = await supabase
      .from("profiles")
      .select(cols)
      .in("user_id", extraIds);
    for (const p of (extras as any[]) || []) {
      if (p?.user_id) map.set(p.user_id, p as RouteTech);
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    (a.full_name || "").localeCompare(b.full_name || "")
  );
}