import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { constantTimeEqual } from "../_shared/secret.ts";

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

    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const isServiceRole = constantTimeEqual(token, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));

    // A service-role bearer is the platform itself: it holds no profile and so
    // has no company of its own, and it keeps the pre-existing platform-wide
    // reach. Every other caller must be an admin and is confined to their own
    // company — companyId stays null only on the service-role path.
    let adminClient: SupabaseClient;
    let companyId: string | null = null;

    if (isServiceRole) {
      adminClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
    } else {
      const caller = await requireTenant(req, { roles: ["admin"] });
      adminClient = caller.supabase;
      companyId = caller.companyId;
    }

    let body: { password?: string; user_ids?: string[] } = {};
    try { body = await req.json(); } catch { /* optional body */ }

    // SECURITY: no server-side default password. The admin client must
    // generate and pass an explicit temporary password for this run.
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);

    // Target: technicians (agent_type = technician) who are plain agents (not admins/managers).
    let targets: string[] = [];
    if (Array.isArray(body.user_ids) && body.user_ids.length > 0) {
      targets = body.user_ids.filter((id) => typeof id === "string");

      // These ids are caller-supplied and are about to have a known password
      // written onto them, so prove they belong to the caller's own company
      // first. "Another company's user" and "no such user" get one answer.
      if (companyId) {
        const { data: members, error: memberErr } = await adminClient
          .from("profiles")
          .select("user_id")
          .eq("company_id", companyId)
          .in("user_id", targets);
        if (memberErr) return json({ error: memberErr.message }, 500);

        const allowed = new Set((members ?? []).map((m) => m.user_id as string));
        if (targets.some((id) => !allowed.has(id))) {
          return json({ error: "One or more users were not found" }, 404);
        }
      }
    } else {
      let techQuery = adminClient
        .from("profiles")
        .select("user_id")
        .eq("agent_type", "technician");
      if (companyId) techQuery = techQuery.eq("company_id", companyId);
      const { data: techs, error: techErr } = await techQuery;
      if (techErr) return json({ error: techErr.message }, 500);

      const ids = (techs ?? []).map((t) => t.user_id as string);

      // SECURITY: `elevated` below is an EXCLUSION set, so this read failing
      // open is the worst possible direction -- a null `roles` made the set
      // empty, which reads as "nobody is privileged" rather than "the check
      // failed", and every admin/manager/hr/office/reporter account that also
      // carries agent_type=technician then had a known password written onto
      // it. The error is bound and refuses.
      //
      // Read in chunks for the same reason: the id list rides in the URL, so a
      // single `.in()` breaks well before the tenant is large. Measured against
      // this project (GET /rest/v1/user_roles?user_id=in.(...)): 300 ids = 200
      // OK, 400 ids = connection failure, 700 ids = HTTP 400, 2000 ids = 414.
      // Both of those surface as { data: null, error }, which is exactly the
      // fail-open above. 100 ids per chunk, not the repo's usual 200, because
      // user_roles fans out -- one row per role per user, and the compat view
      // emits up to five roles, so 200 ids could reach the 1000-row PostgREST
      // cap and truncate silently in the same direction.
      const ROLE_ID_CHUNK = 100;
      const roles: { user_id: string; role: string }[] = [];
      for (let i = 0; i < ids.length; i += ROLE_ID_CHUNK) {
        let rolesQuery = adminClient
          .from("user_roles")
          .select("user_id, role")
          .in("user_id", ids.slice(i, i + ROLE_ID_CHUNK));
        if (companyId) rolesQuery = rolesQuery.eq("company_id", companyId);
        const { data: chunk, error: rolesErr } = await rolesQuery;
        if (rolesErr) return json({ error: rolesErr.message }, 500);
        roles.push(...((chunk ?? []) as { user_id: string; role: string }[]));
      }

      // Roles excluded from a bulk reset, matched against user_roles.role.
      // 'partner' came off this list with the partner product area -- that
      // compat view only ever emits admin|manager|office|agent|reporter, so it
      // could never match anyway.
      const elevated = new Set(
        roles
          .filter((r) => ["admin", "manager", "hr", "office", "reporter"].includes(r.role))
          .map((r) => r.user_id),
      );
      targets = ids.filter((id) => !elevated.has(id));
    }

    const results: { user_id: string; ok: boolean; error?: string }[] = [];
    for (const user_id of targets) {
      // auth.admin.* is not tenant-aware; targets was confined above.
      const { error } = await adminClient.auth.admin.updateUserById(user_id, { password });
      if (error) {
        results.push({ user_id, ok: false, error: error.message });
        continue;
      }
      let profileUpdate = adminClient
        .from("profiles")
        .update({ must_change_password: true })
        .eq("user_id", user_id);
      if (companyId) profileUpdate = profileUpdate.eq("company_id", companyId);
      const { error: pErr } = await profileUpdate;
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
    if (err instanceof TenantAuthError && (err.status === 401 || err.status === 403)) {
      // Same strings and statuses this endpoint has always returned.
      return json({ error: err.status === 401 ? "Unauthorized" : "Admin access required" }, err.status);
    }
    console.error("reset-tech-passwords error:", err);
    return json({ error: "Internal server error" }, 500);
  }
});
