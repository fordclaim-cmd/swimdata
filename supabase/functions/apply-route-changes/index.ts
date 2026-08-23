import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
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
    location_id: z.string().uuid(),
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

/**
 * The boundary the client sends is "last day of the current week" and is not
 * necessarily the weekday being edited. Adding a flat 7 days produced anchors
 * that fell on the WRONG weekday (e.g. a Thursday route anchored to a Friday),
 * which wiped this week's visit and regenerated the series off-cadence.
 * Snap forward to the next occurrence of the edited weekday instead.
 */
function nextWeekdayOnOrAfter(dateStr: string, dayOfWeek: number): string {
  const d = new Date(dateStr + "T12:00:00");
  const delta = (dayOfWeek - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + (delta === 0 ? 7 : delta));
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

  // Set once the edit lock is held, so every exit path releases it.
  let lock: { supabase: any; tech_id: string; day_of_week: number } | null = null;

  try {
    // Resolve the caller's tenant. `supabase` below is the SERVICE ROLE client:
    // RLS (including tenant_fence) does not apply to it, so every statement in
    // this function has to carry company_id itself.
    const caller = await requireTenant(req);
    const supabase = caller.supabase;
    const userId = caller.userId;

    const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: parsed.error.flatten() }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const { tech_id, day_of_week, boundary_date, stops, default_stop_after } = parsed.data;

    // Authorization: admin or manager only
    if (!caller.isAdmin) {
      return new Response(JSON.stringify({ error: "Not authorized" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // tech_id and every stops[].agent_id arrive in the body. Without this check
    // a manager of company A could name company B's technician and have the
    // service-role client rewrite that technician's schedule.
    const agentIds = [...new Set([tech_id, ...stops.map((s) => s.agent_id)])];
    const { data: agents, error: agentError } = await supabase
      .from("profiles")
      .select("id")
      .in("id", agentIds)
      .eq("company_id", caller.companyId);
    if (agentError || !agents || agents.length !== agentIds.length) {
      return new Response(JSON.stringify({ error: "Not authorized" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Validate locations exist, are active, and belong to the caller's tenant
    if (stops.length > 0) {
      const locationIds = [...new Set(stops.map((s) => s.location_id))];
      const { data: locs, error: locError } = await supabase
        .from("locations")
        .select("id")
        .in("id", locationIds)
        .eq("company_id", caller.companyId)
        .eq("active", true);
      if (locError || !locs || locs.length !== locationIds.length) {
        return new Response(JSON.stringify({ error: "One or more locations are invalid or inactive" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    // Two managers editing the same tech/day would interleave their closes and
    // inserts and trip the one-open-assignment-per-pool constraint. Advisory
    // locks can't span separate HTTP calls, so use a short-lived row lock.
    const { data: gotLock, error: lockError } = await supabase.rpc("acquire_route_edit_lock", {
      _agent: tech_id,
      _day: day_of_week,
      _user: userId,
    });
    if (lockError) throw lockError;
    if (!gotLock) {
      return new Response(
        JSON.stringify({ error: "Someone else is editing this technician's day right now. Try again in a few seconds." }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    lock = { supabase, tech_id, day_of_week };

    // Fetch existing active assignments for this tech/day
    const { data: existing, error: existingError } = await supabase
      .from("route_assignments")
      .select("id, location_id, agent_id, day_of_week, visit_frequency, route_order, end_date, anchor_date")
      .eq("company_id", caller.companyId)
      .eq("agent_id", tech_id)
      .eq("day_of_week", day_of_week)
      .eq("active", true)
      .order("route_order");
    if (existingError) throw existingError;

    const existingByLocation = new Map((existing ?? []).map((e) => [e.location_id, e]));
    const nextWeekAnchor = nextWeekdayOnOrAfter(boundary_date, day_of_week);
    const defaultEndDate = computeEndDate(nextWeekAnchor, default_stop_after);

    // Determine which assignments need to be closed:
    // any existing location not in the desired stops, or any whose config differs.
    const toClose: string[] = [];
    const toKeep: string[] = [];
    // Order-only changes are applied in place — closing and rebuilding an
    // assignment for a drag is heavy and churns assignment ids every time.
    const toReorder: { id: string; route_order: number }[] = [];
    for (const old of existing ?? []) {
      const desired = stops.find((s) => s.location_id === old.location_id);
      if (!desired) {
        toClose.push(old.id);
      } else if (
        old.agent_id !== desired.agent_id ||
        old.visit_frequency !== desired.visit_frequency
      ) {
        toClose.push(old.id);
      } else {
        if (old.route_order !== desired.route_order) {
          toReorder.push({ id: old.id, route_order: desired.route_order });
        }
        toKeep.push(old.id);
      }
    }


    // Close assignments by setting end_date to the boundary.
    if (toClose.length > 0) {
      const { error: closeError } = await supabase
        .from("route_assignments")
        .update({ end_date: boundary_date, updated_at: new Date().toISOString(), updated_by: userId })
        .eq("company_id", caller.companyId)
        .in("id", toClose);
      if (closeError) throw closeError;

      // Delete future scheduled visits tied to closed assignments
      const { error: deleteVisitsError } = await supabase
        .from("visits")
        .delete()
        .eq("company_id", caller.companyId)
        .in("route_assignment_id", toClose)
        .gt("scheduled_date", boundary_date)
        .eq("status", "scheduled");
      if (deleteVisitsError) throw deleteVisitsError;
    }

    // Apply in-place reorders to the assignment and to already-generated
    // future visits so the tech app / map / dashboard all show the same order.
    if (toReorder.length > 0) {
      for (const r of toReorder) {
        const { error: raErr } = await supabase
          .from("route_assignments")
          .update({ route_order: r.route_order, updated_at: new Date().toISOString(), updated_by: userId })
          .eq("company_id", caller.companyId)
          .eq("id", r.id);
        if (raErr) throw raErr;

        const { error: vErr } = await supabase
          .from("visits")
          .update({ route_order: r.route_order, updated_by: userId })
          .eq("company_id", caller.companyId)
          .eq("route_assignment_id", r.id)
          .eq("status", "scheduled")
          .gt("scheduled_date", boundary_date);
        if (vErr) throw vErr;
      }
    }

    // Create new assignments for desired stops that are not kept exactly as-is
    const createdAssignments: { id: string; location_id: string; route_order: number }[] = [];

    // A location can only have ONE open (end_date IS NULL) active assignment per
    // weekday — enforced by uniq_active_assignment_per_location_day. When a stop
    // is moved between technicians the previous tech's assignment may still be
    // open, so close every conflicting assignment (any agent) before inserting.
    const toInsert = stops.filter((s) => {
      const old = existingByLocation.get(s.location_id);
      return !(old && toKeep.includes(old.id));
    });
    if (toInsert.length > 0) {
      const insertLocationIds = [...new Set(toInsert.map((s) => s.location_id))];
      const { data: conflicting, error: conflictError } = await supabase
        .from("route_assignments")
        .select("id")
        .eq("company_id", caller.companyId)
        .in("location_id", insertLocationIds)
        .eq("day_of_week", day_of_week)
        .eq("active", true)
        .or(`end_date.is.null,end_date.gt.${boundary_date}`);
      if (conflictError) throw conflictError;
      const conflictIds = (conflicting ?? [])
        .map((c) => c.id)
        .filter((id) => !toClose.includes(id));
      if (conflictIds.length > 0) {
        const { error: closeConflictError } = await supabase
          .from("route_assignments")
          .update({ end_date: boundary_date, updated_at: new Date().toISOString(), updated_by: userId })
          .eq("company_id", caller.companyId)
          .in("id", conflictIds);
        if (closeConflictError) throw closeConflictError;

        const { error: delErr } = await supabase
          .from("visits")
          .delete()
          .eq("company_id", caller.companyId)
          .in("route_assignment_id", conflictIds)
          .gt("scheduled_date", boundary_date)
          .eq("status", "scheduled");
        if (delErr) throw delErr;
      }
    }

    for (const stop of stops) {
      const old = existingByLocation.get(stop.location_id);
      if (old && toKeep.includes(old.id)) {
        // Keep the existing assignment as-is; preserve its original end_date.
        createdAssignments.push({ id: old.id, location_id: old.location_id, route_order: stop.route_order });
        continue;
      }

      const stopEndDate = stop.end_date ?? defaultEndDate;
      const { data: inserted, error: insertError } = await supabase
        .from("route_assignments")
        .insert({
          company_id: caller.companyId,
          location_id: stop.location_id,
          agent_id: stop.agent_id,
          day_of_week: day_of_week,
          visit_frequency: stop.visit_frequency,
          route_order: stop.route_order,
          active: true,
          anchor_date: nextWeekAnchor,
          end_date: stopEndDate,
          created_by: userId,
          updated_by: userId,
        })
        .select("id")
        .single();
      if (insertError) throw insertError;

      const newId = inserted.id;
      createdAssignments.push({ id: newId, location_id: stop.location_id, route_order: stop.route_order });

      // Generate visits for the new assignment (52 weeks out, or until end_date)
      const iv = intervalDays(stop.visit_frequency);
      const capDate = stopEndDate ? new Date(stopEndDate + "T12:00:00").getTime() : null;
      const inserts = [] as Array<{
        company_id: string;
        route_assignment_id: string;
        location_id: string;
        agent_id: string;
        scheduled_date: string;
        visit_type: string;
        route_order: number;
        status: string;
        created_by: string;
        updated_by: string;
      }>;
      const start = new Date(nextWeekAnchor + "T12:00:00");
      for (let w = 0; w < 52; w++) {
        const d = new Date(start.getTime() + w * iv * 86400000);
        if (capDate !== null && d.getTime() > capDate) break;
        inserts.push({
          company_id: caller.companyId,
          route_assignment_id: newId,
          location_id: stop.location_id,
          agent_id: stop.agent_id,
          scheduled_date: d.toISOString().slice(0, 10),
          visit_type: stop.visit_frequency,
          route_order: stop.route_order,
          status: "scheduled",
          // Stamp the admin/manager who built this route: service-role writes have
          // no auth.uid(), so the DB actor trigger cannot infer it.
          created_by: userId,
          updated_by: userId,
        });
      }
      const batches: typeof inserts[] = [];
      for (let i = 0; i < inserts.length; i += 50) batches.push(inserts.slice(i, i + 50));

      // A pool serviced twice a week has a second assignment on another weekday.
      // Visits are also uniquely keyed on (agent_id, location_id, scheduled_date),
      // so clear only the exact dates we are about to (re)create for this weekday —
      // the other day's visits are untouched.
      const dates = inserts.map((i) => i.scheduled_date);
      for (let i = 0; i < dates.length; i += 100) {
        const { error: clearErr } = await supabase
          .from("visits")
          .delete()
          .eq("company_id", caller.companyId)
          .eq("agent_id", stop.agent_id)
          .eq("location_id", stop.location_id)
          .eq("status", "scheduled")
          .in("scheduled_date", dates.slice(i, i + 100));
        if (clearErr) throw clearErr;
      }

      const results = await Promise.allSettled(
        batches.map((b) => supabase.from("visits").upsert(b, { onConflict: "route_assignment_id,scheduled_date", ignoreDuplicates: true })),
      );
      const failed = results.filter((r) => r.status === "rejected" || (r.status === "fulfilled" && (r.value as any).error));
      if (failed.length) {
        console.error("[apply-route-changes] some visits failed to insert", failed);
        throw new Error("Could not rebuild all visits for this stop. Please retry.");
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
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: err instanceof TenantAuthError ? err.status : 500,
      },
    );
  } finally {
    if (lock) {
      await lock.supabase
        .rpc("release_route_edit_lock", { _agent: lock.tech_id, _day: lock.day_of_week })
        .catch((e: unknown) => console.error("[apply-route-changes] lock release failed", e));
    }
  }
});
