import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/** Title-cases agent_type for display, tolerating null/empty. */
function formatAgentType(t: string | null | undefined): string {
  const v = (t ?? "").trim();
  if (!v) return "Technician";
  return v.charAt(0).toUpperCase() + v.slice(1);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    // Verify caller is admin
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) throw new Error("No authorization header");

    // Validate the JWT and resolve the caller's tenant. The returned client is
    // still SERVICE ROLE (RLS off), so every query below must carry the
    // company_id filter itself.
    // Admins manage everything; managers get read-only access so they can send
    // password resets to themselves and technicians.
    let caller;
    try {
      caller = await requireTenant(req, { roles: ["admin", "manager"] });
    } catch (authError) {
      // Keep the exact error strings the frontend already matches on.
      if (authError instanceof TenantAuthError && (authError.status === 401 || authError.status === 403)) {
        throw new Error(authError.status === 403 ? "Admin access required" : "Unauthorized");
      }
      throw authError;
    }
    const supabaseAdmin = caller.supabase;

    // Get all users with profiles and roles — the caller's tenant only.
    const { data: profiles } = await supabaseAdmin
      .from("profiles")
      .select("user_id, full_name, agent_type, phone, avatar_url, created_at, username")
      .eq("company_id", caller.companyId)
      .order("full_name");

    const { data: roles } = await supabaseAdmin
      .from("user_roles")
      .select("user_id, role")
      .eq("company_id", caller.companyId);

    // Get auth users for email & status. auth.admin.listUsers is NOT
    // tenant-aware — it returns every user on the platform — so restrict it to
    // the ids that profiles just confirmed belong to this tenant.
    const tenantUserIds = new Set((profiles || []).map(p => p.user_id));
    const { data: { users: authUsers } } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });

    const userMap = new Map(authUsers?.filter(u => tenantUserIds.has(u.id)).map(u => [u.id, u]) || []);
    const roleMap = new Map<string, string[]>();
    roles?.forEach(r => {
      const existing = roleMap.get(r.user_id) || [];
      existing.push(r.role);
      roleMap.set(r.user_id, existing);
    });

    const result = (profiles || []).map(p => {
      const authUser = userMap.get(p.user_id);
      const userRoles = roleMap.get(p.user_id) || ["agent"];
      const topRole = userRoles.includes("admin") ? "Admin" :
        userRoles.includes("manager") ? "Manager" :
        userRoles.includes("office") ? "Office" :
        userRoles.includes("hr") ? "HR" :
        // agent_type is nullable. Dereferencing it raised a TypeError that the
        // catch below turned into a blanket HTTP 400, so ONE profile with a
        // null agent_type took down the whole Manage Team screen for the tenant.
        formatAgentType(p.agent_type);

      return {
        user_id: p.user_id,
        full_name: p.full_name,
        email: authUser?.email || "",
        username: p.username || "",
        role: topRole,
        agent_type: p.agent_type,
        phone: p.phone,
        created_at: p.created_at,
        last_sign_in: authUser?.last_sign_in_at || null,
        confirmed: !!authUser?.email_confirmed_at,
      };
    });

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
