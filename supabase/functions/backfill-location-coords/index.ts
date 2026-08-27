import { requireTenant, TenantAuthError, type TenantCaller } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

type Loc = {
  id: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

function buildAddress(l: Loc): string {
  return [l.address, l.city, l.state, l.zip]
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .join(", ");
}

async function geocode(address: string, key: string): Promise<{ lat: number; lng: number } | null> {
  const params = new URLSearchParams({ address, key, components: "country:us" });
  const res = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
  if (!res.ok) return null;
  const data = await res.json();
  const loc = data?.results?.[0]?.geometry?.location;
  if (!loc || typeof loc.lat !== "number" || typeof loc.lng !== "number") return null;
  return { lat: loc.lat, lng: loc.lng };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // Admin or manager only. requireTenant validates the bearer token and resolves
  // the caller's tenant from public.profiles; every query below is filtered by it.
  let caller: TenantCaller;
  try {
    caller = await requireTenant(req, { roles: ["admin", "manager"] });
  } catch (err) {
    if (err instanceof TenantAuthError) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: err.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    throw err;
  }

  // SERVICE ROLE client — RLS is off, so every statement carries company_id.
  const admin = caller.supabase;

  // Prefer the unrestricted server key; fall back to the legacy (browser-restricted) key.
  const key = Deno.env.get("GOOGLE_API_KEY") || Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!key) {
    return new Response(JSON.stringify({ error: "Maps key not configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let body: { batchSize?: number } = {};
  try { body = await req.json(); } catch { /* allow empty */ }
  const batchSize = Math.min(Math.max(Number(body.batchSize) || 25, 1), 50);

  // These two counts are what the admin UI turns into "N remaining" and into
  // its loop condition, so a failed count is not cosmetic: it reports ZERO
  // remaining, the UI shows the backfill as finished and disables the button,
  // and the locations that still have no coordinates stay that way with nobody
  // aware of it. Failing the request instead is what the UI already handles —
  // it toasts the error and says "Backfill paused" — and the work is
  // idempotent, so a re-run picks up exactly where this one stopped.
  const { count: remainingBefore, error: beforeErr } = await admin
    .from("locations")
    .select("id", { count: "exact", head: true })
    .eq("company_id", caller.companyId)
    .or("lat.is.null,lng.is.null")
    .eq("active", true);

  if (beforeErr) {
    console.error("[backfill-location-coords] remaining count failed", {
      companyId: caller.companyId, error: beforeErr,
    });
    return new Response(JSON.stringify({ error: beforeErr.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: rows, error: selErr } = await admin
    .from("locations")
    .select("id, address, city, state, zip")
    .eq("company_id", caller.companyId)
    .or("lat.is.null,lng.is.null")
    .eq("active", true)
    .not("address", "is", null)
    .limit(batchSize);

  if (selErr) {
    return new Response(JSON.stringify({ error: selErr.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let updated = 0;
  let skipped = 0;
  let failed = 0;
  const errors: { id: string; error: string }[] = [];

  for (const l of (rows || []) as Loc[]) {
    const addr = buildAddress(l);
    if (!addr) { skipped++; continue; }
    try {
      const geo = await geocode(addr, key);
      if (!geo) { failed++; errors.push({ id: l.id, error: "no_result" }); continue; }
      const { error: updErr } = await admin
        .from("locations")
        .update({ lat: geo.lat, lng: geo.lng })
        .eq("id", l.id)
        .eq("company_id", caller.companyId);
      if (updErr) { failed++; errors.push({ id: l.id, error: updErr.message }); continue; }
      updated++;
    } catch (e: any) {
      failed++;
      errors.push({ id: l.id, error: e?.message || "error" });
    }
  }

  const { count: remainingAfter, error: afterErr } = await admin
    .from("locations")
    .select("id", { count: "exact", head: true })
    .eq("company_id", caller.companyId)
    .or("lat.is.null,lng.is.null")
    .eq("active", true);

  // `remainingAfter ?? 0` below is exactly the coercion that turns a failed
  // count into "done". The batch's own work is already committed, so nothing is
  // lost by reporting the failure — it is logged with the counts and the
  // operator re-runs — but reporting 0 would end the run for good.
  if (afterErr) {
    console.error("[backfill-location-coords] post-batch remaining count failed", {
      companyId: caller.companyId, updated, skipped, failed, error: afterErr,
    });
    return new Response(
      JSON.stringify({ error: `Batch finished (updated ${updated}) but the remaining count failed: ${afterErr.message}` }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }

  return new Response(
    JSON.stringify({
      updated,
      skipped,
      failed,
      remainingBefore: remainingBefore ?? null,
      remainingAfter: remainingAfter ?? 0,
      errors: errors.slice(0, 10),
    }),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
});