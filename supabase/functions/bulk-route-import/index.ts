import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type Row = {
  location_id: string;
  agent_id: string;
  day_of_week: number;
  route_order: number;
  anchor_date: string;
};
type LocUpd = { location_id: string; agent_id: string; day_of_week: number };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    // Admin-only guard. `admin` is the SERVICE ROLE client — RLS, including the
    // tenant_fence policy, does not apply to it, so every statement below has
    // to carry company_id itself.
    const caller = await requireTenant(req);
    const admin = caller.supabase;

    // has_role(uid, 'admin') is the user_roles compat view over profiles.role,
    // where 'admin' is company_role 'owner'. Same effective requirement.
    if (caller.legacyRole !== "admin") {
      return new Response(JSON.stringify({ error: "Forbidden: admin only" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json() as { rows: Row[]; location_updates: LocUpd[] };
    const rows = body.rows;
    const locUpd = body.location_updates;

    // Every location_id and agent_id below is caller-supplied. Confirm each one
    // is in the caller's tenant BEFORE writing: otherwise an owner of company A
    // can insert route_assignments against company B's pools and overwrite
    // their locations rows.
    const locationIds = [...new Set([...rows.map((r) => r.location_id), ...locUpd.map((u) => u.location_id)])];
    const agentIds = [...new Set([...rows.map((r) => r.agent_id), ...locUpd.map((u) => u.agent_id)])];

    const assertAllInTenant = async (table: string, ids: string[]) => {
      let found = 0;
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const { data, error } = await admin
          .from(table)
          .select("id")
          .in("id", chunk)
          .eq("company_id", caller.companyId);
        if (error) throw new Error(`verify ${table}: ${error.message}`);
        found += data?.length ?? 0;
      }
      return found === ids.length;
    };

    if (!(await assertAllInTenant("locations", locationIds)) || !(await assertAllInTenant("profiles", agentIds))) {
      return new Response(JSON.stringify({ error: "Forbidden: one or more locations or agents are not in your company" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 1. Insert route_assignments in chunks
    let inserted = 0;
    const payload = rows.map((r) => ({
      company_id: caller.companyId,
      // route_assignments keys pools by property_id; `location_id` is only the
      // caller-supplied DTO field name. Writing it raised 42703, so this bulk
      // import has never once inserted a row.
      property_id: r.location_id,
      agent_id: r.agent_id,
      day_of_week: r.day_of_week,
      visit_frequency: "weekly",
      route_order: r.route_order,
      active: true,
      anchor_date: r.anchor_date,
      end_date: null,
    }));
    for (let i = 0; i < payload.length; i += 100) {
      const chunk = payload.slice(i, i + 100);
      const { error } = await admin.from("route_assignments").insert(chunk);
      if (error) throw new Error(`insert ra ${i}: ${error.message}`);
      inserted += chunk.length;
    }

    // 2. Update locations (one-by-one so trigger sees single-row NEW state cleanly)
    let updated = 0;
    for (const u of locUpd) {
      const { error } = await admin
        .from("locations")
        .update({
          assigned_agent_id: u.agent_id,
          day_of_week: u.day_of_week,
          monthly_service_client: true,
          visit_frequency: "weekly",
        })
        .eq("id", u.location_id)
        .eq("company_id", caller.companyId);
      if (error) throw new Error(`update loc ${u.location_id}: ${error.message}`);
      updated++;
    }

    // 3. Materialize visits
    // NOTE: materialize_route_visits(days_ahead) takes no tenant argument and
    // runs over every route_assignment on the platform. It is idempotent
    // (ON CONFLICT DO NOTHING) and returns only a row count, but scoping it
    // needs a migration that adds a company parameter — tracked separately.
    const { data: matData, error: matErr } = await admin.rpc("materialize_route_visits", { days_ahead: 60 });
    if (matErr) throw new Error(`materialize: ${matErr.message}`);

    return new Response(
      JSON.stringify({ ok: true, inserted, updated, visits_created: matData }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: err instanceof TenantAuthError ? err.status : 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});