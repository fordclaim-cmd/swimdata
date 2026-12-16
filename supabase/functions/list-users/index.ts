import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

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
    const { data: profiles, error: profilesError } = await supabaseAdmin
      .from("profiles")
      .select("user_id, full_name, agent_type, phone, avatar_url, created_at, username")
      .eq("company_id", caller.companyId)
      .order("full_name");
    // profiles IS the team list — an empty read renders "no users" for a tenant
    // that has plenty, which reads as a permissions problem and sends the admin
    // looking in the wrong place. Answer honestly instead.
    if (profilesError) {
      console.error("[list-users] profile lookup failed:", profilesError);
      return new Response(
        JSON.stringify({ error: "Could not load the team list" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { data: roles, error: rolesError } = await supabaseAdmin
      .from("user_roles")
      .select("user_id, role")
      .eq("company_id", caller.companyId);
    // Missing roles silently default to ["agent"] below, so a failed read
    // demotes every admin and manager on screen — the same failure the
    // listUsers note describes, one column over.
    if (rolesError) {
      console.error("[list-users] role lookup failed:", rolesError);
      return new Response(
        JSON.stringify({ error: "Could not load team roles" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Get auth users for email & status. auth.admin.listUsers is NOT
    // tenant-aware — it returns every user on the platform — so restrict it to
    // the ids that profiles just confirmed belong to this tenant.
    const tenantUserIds = new Set((profiles || []).map(p => p.user_id));
    const listRes = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    // A failure here is NOT fatal — the team list is still useful without
    // emails — but it must not be silent. This returned "Database error
    // finding users" for months (GoTrue cannot scan NULL token columns on
    // seeded auth.users rows), and because the result was destructured
    // straight into a map, every row simply rendered a blank email and a
    // "Pending" badge with nothing logged anywhere.
    if (listRes.error) {
      console.error("[list-users] auth.admin.listUsers failed:", listRes.error.message);
    }
    const authUsers = listRes.data?.users ?? [];
    type AuthUser = (typeof authUsers)[number];

    const userMap = new Map<string, AuthUser>(
      authUsers.filter((u) => tenantUserIds.has(u.id)).map((u) => [u.id, u]),
    );
    const roleMap = new Map<string, string[]>();
    roles?.forEach(r => {
      const existing = roleMap.get(r.user_id) || [];
      existing.push(r.role);
      roleMap.set(r.user_id, existing);
    });

    const result = (profiles || []).map(p => {
      const authUser = userMap.get(p.user_id);
      const userRoles = roleMap.get(p.user_id) || ["agent"];
      // ACCESS LEVEL ONLY — never agent_type.
      //
      // This used to fall through to formatAgentType() for anyone who wasn't
      // admin/manager/office, so the Manage Team "Role" column showed a JOB
      // TITLE ("Technician") for techs and an ACCESS LEVEL ("Admin") for
      // everyone else — two different things in one column. agent_type is
      // returned separately below; the client decides how to label each.
      const topRole = userRoles.includes("admin") ? "admin" :
        userRoles.includes("manager") ? "manager" :
        userRoles.includes("office") ? "office" :
        userRoles.includes("reporter") ? "reporter" :
        "agent";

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
