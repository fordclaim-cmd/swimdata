/**
 * Platform console — the ONLY door to cross-tenant platform data.
 *
 * WHAT IT IS FOR
 * --------------
 * The owner of OnePolerApp needs to see who signed up, who is trialing, and
 * who is actually paying US to use the software. That is a read ACROSS every
 * tenant, and the person asking (joe@floridasbestpools.com) is also an
 * ordinary owner of one tenant. Those two facts must not be conflated: being
 * an owner of a tenant is not the same as being the platform operator.
 *
 * WHY THE BROWSER DOES NOT DO THIS DIRECTLY
 * -----------------------------------------
 * `select * from companies` from the browser would work TODAY for an owner —
 * companies is readable to a signed-in member — and would quietly become the
 * hole this whole design exists to avoid the moment the platform has more than
 * one paying tenant. So the browser gets aggregates from here and nothing else.
 *
 * THE FOUR CHECKS, IN ORDER
 * -------------------------
 *   1. The gateway verifies the JWT. `verify_jwt = true` is pinned explicitly
 *      for this function in supabase/config.toml rather than left to the
 *      gateway default, so an anonymous request never reaches this code.
 *   2. This function requires the token's `role` claim to be literally
 *      "authenticated". THIS IS NOT REDUNDANT WITH (1): the gateway accepts the
 *      project's own service-role and anon keys as bearer tokens, because they
 *      are validly signed JWTs. Without this check the refusal of a service-role
 *      caller rests on the incidental fact that Supabase's service key carries
 *      no `sub` claim — i.e. on the shape of a token rather than on a decision
 *      this function made. Authentication is this function's job, not an
 *      accident of who holds a key.
 *   3. It re-verifies the token against GoTrue and resolves the caller's auth
 *      uid itself. It does NOT trust any id in the request body.
 *   4. The caller must appear in public.platform_admins — a table with RLS on
 *      and ZERO policies, readable only by a BYPASSRLS role. NOT a company
 *      role check: an owner of any tenant is still just an owner.
 * Only then does it call public.platform_company_roster(actor), which checks
 * the allow-list a fifth time in the database and writes its own audit row in
 * the same transaction as the read.
 *
 * WHAT IT RETURNS
 * ---------------
 * Aggregates only — counts, dates, plan names, and the SUBSCRIBER company's own
 * name and slug. There is no code path here that can return a tenant's customer,
 * pool, address, phone or email, because the RPCs' return types cannot express
 * one.
 *
 * NO MONEY IS COMPUTED HERE. Prices are single-source-of-truth in
 * src/marketing/plans.ts, a browser module this Deno function cannot import;
 * mirroring the table here would create the second copy that file forbids by
 * name. Every cents figure on the console is folded client-side from the roster
 * rows this function already returns.
 *
 * NOTE ON THE SERVICE ROLE
 * ------------------------
 * 14 functions in this project already run the service role with no tenant
 * scoping. This is not a 15th: the service-role client here touches exactly
 * two things — the allow-list, keyed on the caller's own uid, and one RPC
 * whose return type is counts.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { corsHeaders } from "../_shared/tenant.ts";

interface RosterRow {
  company_id: string;
  company_name: string;
  signed_up_at: string;
  plan: string;
  plan_interval: string;
  status: string;
  lifecycle_state: string;
  trial_ends_at: string | null;
  trial_days_remaining: number | null;
  current_period_end: string | null;
  canceled_at: string | null;
  cancel_scheduled: boolean;
  has_stripe_subscription: boolean;
  has_stripe_platform_customer: boolean;
  active_user_count: number;
  customer_count: number;
  active_customer_count: number;
  active_pool_count: number;
  last_activity_at: string | null;
}

function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

function anonKey(): string {
  const value = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!value) throw new Error("SUPABASE_ANON_KEY is not configured");
  return value;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the caller's auth uid from the bearer token, or null.
 *
 * Same two-step shape as _shared/tenant.ts `verifyCaller`: getClaims first
 * (works with asymmetric signing keys), then getUser against GoTrue as a
 * second AUTHORITATIVE check — never a looser one. Deliberately not
 * `requireTenant`, because that resolves a COMPANY, and this endpoint is not
 * about a company.
 *
 * Added on top of that shape: the `role` claim must be "authenticated". A
 * service-role or anon key is a validly signed JWT and would otherwise be
 * turned away only because it happens to have no subject. See the header.
 */
async function callerUserId(req: Request): Promise<string | null> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) return null;

  const userClient = createClient(requiredEnv("SUPABASE_URL"), anonKey(), {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  let claimedSub: string | null = null;
  try {
    const { data, error } = await userClient.auth.getClaims(token);
    if (!error) {
      const claims = data?.claims as Record<string, unknown> | undefined;
      const role = typeof claims?.role === "string" ? claims.role : null;
      // A machine key. Validly signed, and still not a person.
      if (role !== null && role !== "authenticated") return null;
      const sub = claims?.sub;
      if (typeof sub === "string" && UUID_RE.test(sub)) claimedSub = sub;
    }
  } catch (err) {
    console.error("getClaims threw", err);
  }

  // Authoritative confirmation against GoTrue. Also fails for any machine key,
  // which has no user behind it.
  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData?.user?.id) return null;
  const userId = userData.user.id;

  if (claimedSub && claimedSub !== userId) return null;
  return userId;
}

/**
 * Tiles, derived ONLY by counting lifecycle_state values. Each state is defined
 * in exactly one place — the CASE expression in public.platform_company_roster
 * — so these counts cannot drift away from the SQL.
 *
 * `paying` requires BOTH status='active' AND a non-null stripe_subscription_id.
 * Tenants that are active with no subscription behind them are counted
 * separately under `activeWithoutSubscription` and are NOT folded into paying
 * or dropped: smoothing that over would show revenue that does not exist.
 */
function summarize(rows: RosterRow[]) {
  const byState: Record<string, number> = {};
  const planMix: Record<string, number> = {};
  for (const r of rows) {
    byState[r.lifecycle_state] = (byState[r.lifecycle_state] ?? 0) + 1;
    planMix[r.plan] = (planMix[r.plan] ?? 0) + 1;
  }
  const n = (k: string) => byState[k] ?? 0;

  return {
    signupsTotal: rows.length, // companies.created_at — every row is a sign-up
    paying: n("paying"), // status='active' AND stripe_subscription_id is not null
    activeWithoutSubscription: n("active_without_subscription"), // the discrepancy
    trialing: n("trialing"), // status='trialing' AND trial_ends_at in the future
    trialExpired: n("trial_expired"), // lapsed without converting
    canceled: n("canceled"),
    pastDue: n("past_due"),
    suspended: n("suspended"),
    unknown: n("unknown"),
    planMix,
    totalActiveUsers: rows.reduce((a, r) => a + r.active_user_count, 0),
    totalActivePools: rows.reduce((a, r) => a + r.active_pool_count, 0),
  };
}

/** Sign-ups bucketed by calendar day, from companies.created_at. */
function signupsByDay(rows: RosterRow[]) {
  const buckets: Record<string, number> = {};
  for (const r of rows) {
    const day = r.signed_up_at.slice(0, 10);
    buckets[day] = (buckets[day] ?? 0) + 1;
  }
  return Object.entries(buckets)
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const userId = await callerUserId(req);
    if (!userId) return json({ error: "Unauthorized" }, 401);

    let action = "overview";
    try {
      const body = await req.json();
      if (body && typeof body.action === "string") action = body.action;
    } catch {
      // No body, or not JSON. "overview" is the default and the only other
      // accepted values are "check" and "fixtures", so a malformed body cannot
      // widen access.
    }
    if (action !== "overview" && action !== "check" && action !== "fixtures") {
      return json({ error: "Unknown action" }, 400);
    }

    const supabase = createClient(
      requiredEnv("SUPABASE_URL"),
      requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
      { auth: { persistSession: false } },
    );

    // The allow-list, keyed on the CALLER'S OWN uid. This is the gate; a
    // company role is never consulted anywhere in this function.
    const { data: admin, error: adminError } = await supabase
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();

    if (adminError) {
      console.error("platform_admins lookup failed", adminError);
      // Fail CLOSED. An unreadable allow-list is not permission.
      return json({ error: "Forbidden" }, 403);
    }

    const isPlatformAdmin = !!admin;

    // "check" answers only about the caller themselves, so it reveals nothing
    // they do not already know. It reads no tenant data and writes no audit
    // row, which is what makes it cheap enough for the nav to ask on load.
    if (action === "check") {
      return json({ isPlatformAdmin });
    }

    if (!isPlatformAdmin) {
      // Refusals are recorded too, in the platform-scoped audit table — never
      // in activity_log, which the inspected tenant could delete from.
      await supabase.from("platform_admin_audit").insert({
        actor_user_id: userId,
        action: "platform_console.denied",
        params: { reason: "not_a_platform_admin" },
      });
      // Deliberately does not admit that an allow-list exists.
      return json({ error: "Forbidden" }, 403);
    }

    // Which tenants are seeded fixtures. Deliberately BEHIND the gate above and
    // behind the deny-audit write — it is a cross-tenant read like any other,
    // and it is NOT beside "check", which answers only about the caller.
    //
    // NO MONEY IS COMPUTED HERE, or anywhere in this function. Prices live in
    // src/marketing/plans.ts, which says in as many words that there is exactly
    // one price per plan and it must not be hardcoded anywhere else. This is a
    // Deno module and cannot import from src/, so copying the table into here
    // would create precisely the second copy that file forbids. The client
    // folds the roster rows against plans.ts instead; see rollUpRevenue() in
    // src/lib/platform-console.ts. All this action adds to the wire is one
    // boolean per tenant.
    if (action === "fixtures") {
      const { data: slugRows, error: slugError } = await supabase.rpc(
        "platform_company_slugs",
        { p_actor: userId },
      );
      if (slugError) {
        console.error("platform_company_slugs failed", slugError);
        return json({ error: "Could not load platform tenant identity." }, 500);
      }
      const rows = (slugRows ?? []) as Array<{ company_id: string; slug: string | null }>;
      return json({
        generatedAt: new Date().toISOString(),
        companies: rows.map((r) => ({
          company_id: r.company_id,
          slug: r.slug,
          // The fixture rule lives HERE and only here. scripts/seed-platform-tenants.sql
          // prefixes every row it creates with "seed-".
          is_fixture: typeof r.slug === "string" && r.slug.startsWith("seed-"),
        })),
      });
    }

    const { data, error } = await supabase.rpc("platform_company_roster", {
      p_actor: userId,
    });

    if (error) {
      console.error("platform_company_roster failed", error);
      return json({ error: "Could not load the platform roster." }, 500);
    }

    const companies = (data ?? []) as RosterRow[];

    return json({
      generatedAt: new Date().toISOString(),
      summary: summarize(companies),
      signupsByDay: signupsByDay(companies),
      companies,
    });
  } catch (err) {
    console.error("platform-console failed", err);
    return json({ error: "Could not load the platform roster." }, 500);
  }
});
