import { createClient } from "npm:@supabase/supabase-js@2.57.2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type Row = {
  property_id: string;
  agent_id: string;
  day_of_week: number;
  route_order: number;
  anchor_date: string;
};
type LocUpd = { property_id: string; agent_id: string; day_of_week: number };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } },
    );

    // Admin-only guard
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "");
    if (!jwt) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { data: isAdmin, error: roleErr } = await admin.rpc("has_role", {
      _user_id: userData.user.id, _role: "admin",
    });
    if (roleErr || !isAdmin) {
      return new Response(JSON.stringify({ error: "Forbidden: admin only" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json() as { rows: Row[]; location_updates: LocUpd[] };
    const rows = body.rows;
    const locUpd = body.location_updates;

    // 1. Insert route_assignments in chunks
    let inserted = 0;
    const payload = rows.map((r) => ({
      property_id: r.property_id,
      agent_id: r.agent_id,
      day_of_week: r.day_of_week,
      visit_frequency: "weekly_maintenance",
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
          visit_frequency: "weekly_maintenance",
        })
        .eq("id", u.property_id);
      if (error) throw new Error(`update loc ${u.property_id}: ${error.message}`);
      updated++;
    }

    // 3. Materialize visits
    const { data: matData, error: matErr } = await admin.rpc("materialize_route_visits", { days_ahead: 60 });
    if (matErr) throw new Error(`materialize: ${matErr.message}`);

    return new Response(
      JSON.stringify({ ok: true, inserted, updated, visits_created: matData }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});