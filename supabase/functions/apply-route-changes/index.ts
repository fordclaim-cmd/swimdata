import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { z } from "npm:zod@3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const BodySchema = z.object({
  tech_id: z.string().uuid(),
  day_of_week: z.number().int().min(0).max(6),
  boundary_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  stops: z.array(z.object({
    property_id: z.string().uuid(),
    route_order: z.number().int().min(0),
    agent_id: z.string().uuid(),
    visit_frequency: z.enum(["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"]),
    end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })).min(0),
  default_stop_after: z.enum(["never", "3months", "6months", "1year"]).optional().default("never"),
});

function intervalDays(freq: string): number {
  switch (freq) {
    case "biweekly_maintenance": return 14;
    case "triweekly_maintenance": return 21;
    default: return 7;
  }
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function computeEndDate(anchor: string, stopAfter: string): string | null {
  if (stopAfter === "never") return null;
  const d = new Date(anchor + "T12:00:00");
  if (stopAfter === "3months") d.setMonth(d.getMonth() + 3);
  else if (stopAfter === "6months") d.setMonth(d.getMonth() + 6);
  else if (stopAfter === "1year") d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) throw new Error("Unauthorized");
    const token = authHeader.replace("Bearer ", "");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } },
    );

    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    if (userError || !userData.user) throw new Error("Unauthorized");
    const userId = userData.user.id;

    const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: parsed.error.flatten() }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const { tech_id, day_of_week, boundary_date, stops, default_stop_after } = parsed.data;

    // Authorization: admin or manager only
    const { data: roles, error: rolesError } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .in("role", ["admin", "manager"]);
    if (rolesError || !roles?.length) {
      return new Response(JSON.stringify({ error: "Not authorized" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Validate locations exist and are active
    if (stops.length > 0) {
      const locationIds = [...new Set(stops.map((s) => s.property_id))];
      const { data: locs, error: locError } = await supabase
        .from("locations")
        .select("id")
        .in("id", locationIds)
        .eq("active", true);
      if (locError || !locs || locs.length !== locationIds.length) {
        return new Response(JSON.stringify({ error: "One or more locations are invalid or inactive" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    // Fetch existing active assignments for this tech/day
    const { data: existing, error: existingError } = await supabase
      .from("route_assignments")
      .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, end_date, anchor_date")
      .eq("agent_id", tech_id)
      .eq("day_of_week", day_of_week)
      .eq("active", true)
      .order("route_order");
    if (existingError) throw existingError;

    const existingByLocation = new Map((existing ?? []).map((e) => [e.property_id, e]));
    const nextWeekAnchor = addDays(boundary_date, 7);
    const defaultEndDate = computeEndDate(nextWeekAnchor, default_stop_after);

    // Determine which assignments need to be closed:
    // any existing location not in the desired stops, or any whose config differs.
    const toClose: string[] = [];
    const toKeep: string[] = [];
    for (const old of existing ?? []) {
      const desired = stops.find((s) => s.property_id === old.property_id);
      if (!desired) {
        toClose.push(old.id);
      } else if (
        old.agent_id !== desired.agent_id ||
        old.visit_frequency !== desired.visit_frequency ||
        old.route_order !== desired.route_order
      ) {
        toClose.push(old.id);
      } else {
        toKeep.push(old.id);
      }
    }


    // Close assignments by setting end_date to the boundary.
    if (toClose.length > 0) {
      const { error: closeError } = await supabase
        .from("route_assignments")
        .update({ end_date: boundary_date, updated_at: new Date().toISOString() })
        .in("id", toClose);
      if (closeError) throw closeError;

      // Delete future scheduled visits tied to closed assignments
      const { error: deleteVisitsError } = await supabase
        .from("visits")
        .delete()
        .in("route_assignment_id", toClose)
        .gt("scheduled_date", boundary_date)
        .eq("status", "scheduled");
      if (deleteVisitsError) throw deleteVisitsError;
    }

    // Create new assignments for desired stops that are not kept exactly as-is
    const createdAssignments: { id: string; property_id: string; route_order: number }[] = [];
    for (const stop of stops) {
      const old = existingByLocation.get(stop.property_id);
      if (old && toKeep.includes(old.id)) {
        // Keep the existing assignment as-is; preserve its original end_date.
        createdAssignments.push({ id: old.id, property_id: old.property_id, route_order: stop.route_order });
        continue;
      }

      const stopEndDate = stop.end_date ?? defaultEndDate;
      const { data: inserted, error: insertError } = await supabase
        .from("route_assignments")
        .insert({
          property_id: stop.property_id,
          agent_id: stop.agent_id,
          day_of_week: day_of_week,
          visit_frequency: stop.visit_frequency,
          route_order: stop.route_order,
          active: true,
          anchor_date: nextWeekAnchor,
          end_date: stopEndDate,
        })
        .select("id")
        .single();
      if (insertError) throw insertError;

      const newId = inserted.id;
      createdAssignments.push({ id: newId, property_id: stop.property_id, route_order: stop.route_order });

      // Generate visits for the new assignment (52 weeks out, or until end_date)
      const iv = intervalDays(stop.visit_frequency);
      const capDate = stopEndDate ? new Date(stopEndDate + "T12:00:00").getTime() : null;
      const inserts = [] as Array<{
        route_assignment_id: string;
        property_id: string;
        agent_id: string;
        scheduled_date: string;
        visit_type: string;
        route_order: number;
        status: string;
      }>;
      const start = new Date(nextWeekAnchor + "T12:00:00");
      for (let w = 0; w < 52; w++) {
        const d = new Date(start.getTime() + w * iv * 86400000);
        if (capDate !== null && d.getTime() > capDate) break;
        inserts.push({
          route_assignment_id: newId,
          property_id: stop.property_id,
          agent_id: stop.agent_id,
          scheduled_date: d.toISOString().slice(0, 10),
          visit_type: stop.visit_frequency,
          route_order: stop.route_order,
          status: "scheduled",
        });
      }
      const batches: typeof inserts[] = [];
      for (let i = 0; i < inserts.length; i += 50) batches.push(inserts.slice(i, i + 50));
      const results = await Promise.allSettled(
        batches.map((b) => supabase.from("visits").upsert(b, { onConflict: "route_assignment_id,scheduled_date", ignoreDuplicates: true })),
      );
      if (results.some((r) => r.status === "rejected" || (r.status === "fulfilled" && r.value.error))) {
        console.error("[apply-route-changes] some visits failed to insert", results);
      }
    }

    return new Response(
      JSON.stringify({ ok: true, closed: toClose.length, created: createdAssignments.length, assignments: createdAssignments }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 },
    );
  } catch (err) {
    console.error("[apply-route-changes] error:", err);
    return new Response(
      JSON.stringify({ error: (err as Error)?.message || String(err) }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 500 },
    );
  }
});
