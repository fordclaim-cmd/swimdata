import { assertRowInTenant, requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Verify caller is admin and resolve their tenant. adminClient is still
    // SERVICE ROLE (RLS off), so the tenant boundary is enforced explicitly on
    // every statement below.
    let caller;
    try {
      caller = await requireTenant(req, { roles: ["admin"] });
    } catch (authError) {
      // Keep the original status codes and error strings.
      if (authError instanceof TenantAuthError && (authError.status === 401 || authError.status === 403)) {
        return new Response(
          JSON.stringify({ error: authError.status === 403 ? "Admin access required" : "Unauthorized" }),
          { status: authError.status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      throw authError;
    }

    const adminClient = caller.supabase;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { user_id, full_name, email, password, role, agent_type, phone, email_confirm } = body as {
      user_id?: string; full_name?: string; email?: string; password?: string;
      role?: string; agent_type?: string; phone?: string; email_confirm?: boolean;
    };

    // Validate required field
    if (!user_id || typeof user_id !== "string") {
      return new Response(JSON.stringify({ error: "user_id is required" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(user_id)) {
      return new Response(JSON.stringify({ error: "Invalid user_id format" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Validate enum fields
    // The ONE access-level vocabulary, matching the user_roles compat view.
// "hr" is deliberately absent: it is not a company_role, and the
// user_roles_write trigger silently mapped it to 'tech' — so saving a
// user as HR quietly DEMOTED them to technician with no error.
    const validRoles = ["admin", "manager", "office", "agent", "reporter"];
    // Job title only — carries no access. Kept in sync with JOB_TITLES in
    // AdminUsersTable.
    const validAgentTypes = ["technician", "repairman", "sales", "contractor", "manager"];

    if (role && !validRoles.includes(role)) {
      return new Response(JSON.stringify({ error: "Invalid role value" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (agent_type && !validAgentTypes.includes(agent_type)) {
      return new Response(JSON.stringify({ error: "Invalid agent_type value" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (password && (typeof password !== "string" || password.length < 6)) {
      return new Response(JSON.stringify({ error: "Password must be at least 6 characters" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // The target user must belong to the caller's tenant. auth.admin.* is not
    // tenant-aware, so without this an admin of one company could set the
    // password of any user on the platform. profiles.id IS the auth user id.
    await assertRowInTenant(caller, "profiles", user_id);

    // Update auth user (email, password)
    const authUpdate: Record<string, unknown> = {};
    if (email && typeof email === "string") authUpdate.email = email.trim().slice(0, 255);
    if (password) authUpdate.password = password;
    if (email_confirm) authUpdate.email_confirm = true;

    if (Object.keys(authUpdate).length > 0) {
      const { error: authErr } = await adminClient.auth.admin.updateUserById(user_id, authUpdate);
      if (authErr) {
        console.error("Auth update error:", JSON.stringify(authErr));
        return new Response(JSON.stringify({ error: authErr.message || "Auth update failed" }), {
          status: authErr.status || 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Update profile
    const profileUpdate: Record<string, unknown> = {};
    if (full_name !== undefined) profileUpdate.full_name = String(full_name).trim().slice(0, 200);
    if (agent_type) profileUpdate.agent_type = agent_type;
    if (phone !== undefined) profileUpdate.phone = phone ? String(phone).trim().slice(0, 30) : null;

    if (Object.keys(profileUpdate).length > 0) {
      const { error: profileErr } = await adminClient
        .from("profiles")
        .update(profileUpdate)
        .eq("user_id", user_id)
        .eq("company_id", caller.companyId);
      if (profileErr) {
        return new Response(JSON.stringify({ error: "Profile update failed" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Update role if provided
    if (role && validRoles.includes(role)) {
      await adminClient
        .from("user_roles")
        .delete()
        .eq("user_id", user_id)
        .eq("company_id", caller.companyId);
      const { error: roleErr } = await adminClient
        .from("user_roles")
        .insert({ user_id, role, company_id: caller.companyId });
      if (roleErr) {
        return new Response(JSON.stringify({ error: "Role update failed" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    if (err instanceof TenantAuthError) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: err.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    console.error("update-user error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
