// Nightly (05:00 America/New_York) visit materializer.
//
// For every active route_assignment, upserts one visit per matching cadence
// date in the next 14 days. Cadence = day_of_week + frequency interval
// (weekly=7, biweekly=14, triweekly=21), anchored on route_assignments.anchor_date.
//
// Implemented as a thin wrapper over the SECURITY DEFINER SQL function
// public.materialize_route_visits(days_ahead), which does the whole cadence in
// one INSERT ... ON CONFLICT DO NOTHING. Keeping the loop in SQL keeps this
// idempotent and O(1) round-trips.
//
// That function skips any date that already has a live visit for the property,
// including one a dispatcher added by hand with no route_assignment_id. It has
// to: this runs unattended against every tenant, and while it was blind to
// hand-added visits it either double-booked the pool or -- once
// visits_one_live_per_property_date existed -- aborted the entire night's run
// for every other tenant on one tenant's 23505.
import { createClient } from "npm:@supabase/supabase-js@2.112.4";
import { corsHeaders } from "npm:@supabase/supabase-js@2.112.4/cors";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Allow the caller to override the window (defaults to 14 days).
    let daysAhead = 14;
    try {
      if (req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        if (typeof body?.days_ahead === "number" && body.days_ahead > 0 && body.days_ahead <= 60) {
          daysAhead = Math.floor(body.days_ahead);
        }
      }
    } catch {
      // Ignore body parse errors — use default.
    }

    const { data, error } = await supabase.rpc("materialize_route_visits", {
      days_ahead: daysAhead,
    });
    if (error) throw error;

    return new Response(
      JSON.stringify({ ok: true, days_ahead: daysAhead, inserted: data ?? 0 }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 },
    );
  } catch (err) {
    console.error("[materialize-visits] error:", err);
    return new Response(
      JSON.stringify({ ok: false, error: (err as Error)?.message || String(err) }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 500 },
    );
  }
});