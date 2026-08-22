import { supabase } from "@/integrations/supabase/client";

export type RouteTech = { user_id: string; full_name: string; agent_type?: string | null };

/**
 * Returns profiles that should appear in route pickers:
 * agent_type='technician' or 'manager', anyone with the admin role, OR anyone
 * currently holding an active route assignment. Managers are included because
 * they run service calls too, and the admin-role lookup is invisible to
 * non-admin users (user_roles RLS only exposes your own rows), which would
 * otherwise hide admin/manager staff from everyone else's pickers.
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


  const [techRes, raRes, adminRes] = await Promise.all([
    supabase.from("profiles").select(cols).in("agent_type", ["technician", "manager"]),
    // PostgREST caps rows at 1000 by default; there are already ~500 active
    // assignments, and silently truncating this list would drop technicians
    // from every route picker in the app.
    supabase.from("route_assignments").select("agent_id").eq("active", true).limit(5000),
    supabase.from("user_roles").select("user_id").eq("role", "admin"),
  ]);

  const map = new Map<string, RouteTech>();
  for (const p of (techRes.data as any[]) || []) {
    if (p?.user_id) map.set(p.user_id, p as RouteTech);
  }

  const extraIds = Array.from(
    new Set(
      [
        ...((raRes.data as any[]) || []).map((r) => r.agent_id),
        ...((adminRes.data as any[]) || []).map((r) => r.user_id),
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