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
//
// WHO MAY CALL THIS, and as what. This function used to perform no caller
// check of its own: it built a service-role client and called the
// PLATFORM-WIDE writer for whoever knocked. The only gate was the gateway's
// verify_jwt, which the project's still-enabled legacy anon key satisfies --
// so any holder of a public-by-design key could trigger a write across every
// tenant's visits. Two callers exist, and they get two different RPCs:
//
//   1. THE CRON, presenting the service-role key. It may run the platform-wide
//      materialize_route_visits(days_ahead), because running unattended
//      against every tenant is its entire purpose.
//   2. A SIGNED-IN USER, from LocationDetail's "monthly service" toggle. They
//      go through requireTenant and get materialize_my_route_visits(_start,
//      _end), which self-fences on auth_company_id() and cannot reach another
//      tenant's rows whatever the caller sends.
//
// Anything else is refused. There is no third path.
import { createClient } from "npm:@supabase/supabase-js@2.112.4";
import { corsHeaders } from "npm:@supabase/supabase-js@2.112.4/cors";
import { isServiceRoleCaller } from "../_shared/service-role.ts";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status,
  });
}

/** YYYY-MM-DD in UTC, which is what the SQL side compares against. */
function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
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

    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const authHeader = req.headers.get("Authorization");

    // ── PATH 1: the cron, as the service role → platform-wide ──────────────
    if (isServiceRoleCaller(authHeader, serviceRoleKey)) {
      const supabase = createClient(Deno.env.get("SUPABASE_URL")!, serviceRoleKey!);
      const { data, error } = await supabase.rpc("materialize_route_visits", {
        days_ahead: daysAhead,
      });
      if (error) throw error;
      return json({ ok: true, scope: "platform", days_ahead: daysAhead, inserted: data ?? 0 });
    }

    // ── PATH 2: a signed-in user → their own tenant only ───────────────────
    // requireTenant validates the JWT and resolves company_id from profiles.
    // The RPC it calls reads auth_company_id() from the SAME JWT, so the
    // user-scoped client is built with the caller's bearer, not the service
    // role: the fence is the token, and a service-role client would bypass it.
    let caller;
    try {
      caller = await requireTenant(req, { roles: ["owner", "dispatcher", "office"] });
    } catch (err) {
      if (err instanceof TenantAuthError) {
        return json({ ok: false, error: err.status === 401 ? "Unauthorized" : "Forbidden" }, err.status);
      }
      throw err;
    }

    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    if (!anonKey) throw new Error("SUPABASE_ANON_KEY is not configured");
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, anonKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: authHeader ?? "" } },
    });

    const start = new Date();
    const end = new Date(start.getTime() + daysAhead * 86_400_000);
    const { data, error } = await userClient.rpc("materialize_my_route_visits", {
      _start: isoDate(start),
      _end: isoDate(end),
    });
    if (error) throw error;

    return json({
      ok: true,
      scope: "tenant",
      company_id: caller.companyId,
      days_ahead: daysAhead,
      inserted: data ?? 0,
    });
  } catch (err) {
    console.error("[materialize-visits] error:", err);
    return json({ ok: false, error: (err as Error)?.message || String(err) }, 500);
  }
});
