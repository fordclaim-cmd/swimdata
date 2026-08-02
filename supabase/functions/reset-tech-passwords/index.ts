import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);

    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const token = authHeader.replace("Bearer ", "").trim();
    const isServiceRole = token === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!isServiceRole) {
      const { data: { user: caller } } = await adminClient.auth.getUser(token);
      if (!caller) return json({ error: "Unauthorized" }, 401);

      const { data: roleCheck } = await adminClient
        .from("user_roles")
        .select("role")
        .eq("user_id", caller.id)
        .eq("role", "admin")
        .maybeSingle();
      if (!roleCheck) return json({ error: "Admin access required" }, 403);
    }

    let body: { password?: string; user_ids?: string[] } = {};
    try { body = await req.json(); } catch { /* optional body */ }

    // No default password. A shared literal here is a working credential for every
    // technician account, and committing one puts it in every clone of this repo.
    const password = typeof body.password === "string" ? body.password : "";
    if (!password) return json({ error: "A password must be supplied" }, 400);
    if (password.length < 12) return json({ error: "Password must be at least 12 characters" }, 400);

    // Target: technicians (agent_type = technician) who are plain agents (not admins/managers).
    let targets: string[] = [];
    if (Array.isArray(body.user_ids) && body.user_ids.length > 0) {
      targets = body.user_ids.filter((id) => typeof id === "string");
    } else {
      const { data: techs, error: techErr } = await adminClient
        .from("profiles")
        .select("user_id")
        .eq("agent_type", "technician");
      if (techErr) return json({ error: techErr.message }, 500);

      const ids = (techs ?? []).map((t) => t.user_id);
      const { data: roles } = await adminClient
        .from("user_roles")
        .select("user_id, role")
        .in("user_id", ids);

      const elevated = new Set(
        (roles ?? [])
          .filter((r) => ["admin", "manager", "hr", "office", "reporter", "partner"].includes(r.role))
          .map((r) => r.user_id),
      );
      targets = ids.filter((id) => !elevated.has(id));
    }

    const results: { user_id: string; ok: boolean; error?: string }[] = [];
    for (const user_id of targets) {
      const { error } = await adminClient.auth.admin.updateUserById(user_id, { password });
      if (error) {
        results.push({ user_id, ok: false, error: error.message });
        continue;
      }
      const { error: pErr } = await adminClient
        .from("profiles")
        .update({ must_change_password: true })
        .eq("user_id", user_id);
      results.push({ user_id, ok: !pErr, error: pErr?.message });
    }

    const failed = results.filter((r) => !r.ok);
    return json({
      success: failed.length === 0,
      updated: results.filter((r) => r.ok).length,
      failed: failed.length,
      error: failed.length ? failed[0].error : undefined,
      results,
    });
  } catch (err) {
    console.error("reset-tech-passwords error:", err);
    return json({ error: "Internal server error" }, 500);
  }
});
