import { supabase } from "@/integrations/supabase/client";

export type RouteTech = { user_id: string; full_name: string; agent_type?: string | null };

/**
 * Returns profiles that should appear in route pickers: anyone whose ACCESS
 * LEVEL can be assigned work (tech, dispatcher, owner, office), plus anyone
 * currently holding an active route assignment.
 *
 * Selection used to key off `agent_type in ('technician','manager')` — a job
 * title, not a permission. That disagreed with the `get_assignable_staff` RPC
 * below (which has always filtered by role), so the fallback path returned a
 * DIFFERENT set of people than the primary one: a tech titled "Repairman" or
 * "Sales" vanished from every picker, while anyone titled "Manager" appeared
 * regardless of whether they could be assigned a route at all.
 */
export async function fetchRouteTechs(withAgentType = false): Promise<RouteTech[]> {
  const cols = withAgentType ? "user_id, full_name, agent_type" : "user_id, full_name";

  // Preferred path: a security-definer RPC that already unions technicians,
  // managers, admins and anyone holding an active route assignment. It sees
  // past `user_roles` RLS, so managers/admins appear for every signed-in user.
  // EXECUTE is granted to `authenticated` only, so skip it entirely when the
  // session is missing/expired — otherwise PostgREST calls it as `anon` and
  // Postgres logs a "permission denied for function" error.
  const { data: sess } = await supabase.auth.getSession();
  if (sess?.session) {
    const rpc = await (supabase as any).rpc("get_assignable_staff");
    if (!rpc.error && Array.isArray(rpc.data)) {
      return (rpc.data as any[])
        .filter((p) => !!p?.user_id)
        .map((p) => ({ user_id: p.user_id, full_name: p.full_name, agent_type: p.agent_type }))
        .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
    }
  }


  // Mirrors get_assignable_staff: role decides, and `role` lives on `profiles`
  // itself, so this needs no second lookup through the user_roles view (whose
  // RLS only ever exposes the caller's own row anyway).
  const [techRes, raRes] = await Promise.all([
    supabase.from("profiles").select(cols).in("role", ["tech", "dispatcher", "owner", "office"]),
    // PostgREST caps rows at 1000 by default; there are already ~500 active
    // assignments, and silently truncating this list would drop technicians
    // from every route picker in the app.
    supabase.from("route_assignments").select("agent_id").eq("active", true).limit(5000),
  ]);

  const map = new Map<string, RouteTech>();
  for (const p of (techRes.data as any[]) || []) {
    if (p?.user_id) map.set(p.user_id, p as RouteTech);
  }

  const extraIds = Array.from(
    new Set(
      [
        ...((raRes.data as any[]) || []).map((r) => r.agent_id),
      ]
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