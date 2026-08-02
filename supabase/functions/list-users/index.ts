import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Verify caller is admin
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) throw new Error("No authorization header");

    const token = authHeader.replace("Bearer ", "").trim();

    // Validate the JWT using a user-scoped client (works with signing-keys).
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${token}` } } }
    );
    const { data: claimsData, error: claimsError } = await userClient.auth.getClaims(token);
    if (claimsError || !claimsData?.claims?.sub) {
      console.error("getClaims failed", claimsError);
      throw new Error("Unauthorized");
    }
    const user = { id: claimsData.claims.sub as string };

    // Admins manage everything; managers get read-only access so they can send
    // password resets to themselves and technicians.
    const { data: roleCheck } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id)
      .in("role", ["admin", "manager"]);

    if (!roleCheck || roleCheck.length === 0) throw new Error("Admin access required");

    // Get all users with profiles and roles
    const { data: profiles } = await supabaseAdmin
      .from("profiles")
      .select("user_id, full_name, agent_type, phone, avatar_url, created_at, username")
      .order("full_name");

    const { data: roles } = await supabaseAdmin
      .from("user_roles")
      .select("user_id, role");

    // Get auth users for email & status
    const { data: { users: authUsers } } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });

    const userMap = new Map(authUsers?.map(u => [u.id, u]) || []);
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
        p.agent_type.charAt(0).toUpperCase() + p.agent_type.slice(1);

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
