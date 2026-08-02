import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    // Verify caller is admin
    const { data: { user: caller } } = await adminClient.auth.getUser(
      authHeader.replace("Bearer ", "")
    );
    if (!caller) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: roleCheck } = await adminClient
      .from("user_roles")
      .select("role")
      .eq("user_id", caller.id)
      .eq("role", "admin")
      .maybeSingle();
    if (!roleCheck) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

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
    const validRoles = ["admin", "agent", "manager", "hr", "office"];
    const validAgentTypes = ["technician", "repairman", "sales", "contractor", "manager", "office_support"];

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
        .eq("user_id", user_id);
      if (profileErr) {
        return new Response(JSON.stringify({ error: "Profile update failed" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Update role if provided
    if (role && validRoles.includes(role)) {
      await adminClient.from("user_roles").delete().eq("user_id", user_id);
      const { error: roleErr } = await adminClient
        .from("user_roles")
        .insert({ user_id, role });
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
    console.error("update-user error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
