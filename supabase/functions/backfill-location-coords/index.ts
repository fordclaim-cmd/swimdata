import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const userClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );
  const token = authHeader.replace("Bearer ", "");
  const { data: claims, error: claimsErr } = await userClient.auth.getClaims(token);
  if (claimsErr || !claims?.claims) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  const userId = claims.claims.sub as string;

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Admin or manager only
  const { data: roles } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  const allowed = (roles || []).some((r: any) => r.role === "admin" || r.role === "manager");
  if (!allowed) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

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

  const { count: remainingBefore } = await admin
    .from("locations")
    .select("id", { count: "exact", head: true })
    .or("lat.is.null,lng.is.null")
    .eq("active", true);

  const { data: rows, error: selErr } = await admin
    .from("locations")
    .select("id, address, city, state, zip")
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
        .eq("id", l.id);
      if (updErr) { failed++; errors.push({ id: l.id, error: updErr.message }); continue; }
      updated++;
    } catch (e: any) {
      failed++;
      errors.push({ id: l.id, error: e?.message || "error" });
    }
  }

  const { count: remainingAfter } = await admin
    .from("locations")
    .select("id", { count: "exact", head: true })
    .or("lat.is.null,lng.is.null")
    .eq("active", true);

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