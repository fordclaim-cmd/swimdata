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

// This function only ever geocodes server-side, so it needs the unrestricted/IP-restricted
// GOOGLE_API_KEY. GOOGLE_MAPS_API_KEY is HTTP-referrer-restricted for the browser JS SDK and
// makes the geocoding web service answer REQUEST_DENIED; it is kept only as a fallback so the
// function keeps working until the new secret is added.
function getServerKey(): string | undefined {
  const serverKey = Deno.env.get("GOOGLE_API_KEY");
  if (serverKey) return serverKey;
  const fallback = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (fallback) {
    console.warn(
      "[backfill-location-coords] GOOGLE_API_KEY is not set; falling back to the browser key " +
      "GOOGLE_MAPS_API_KEY. If that key is HTTP-referrer-restricted every geocode will fail with " +
      "REQUEST_DENIED. Set the GOOGLE_API_KEY secret (unrestricted or IP-restricted).",
    );
  }
  return fallback;
}

async function geocode(address: string, key: string): Promise<{ lat: number; lng: number } | null> {
  const params = new URLSearchParams({ address, key, components: "country:us" });
  const res = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = await res.json();
  // Google answers HTTP 200 even for key problems, with the detail in `status`. Surfacing it
  // keeps a misconfigured key from being reported as "address had no result".
  if (data?.status && data.status !== "OK" && data.status !== "ZERO_RESULTS") {
    throw new Error(data.error_message ? `${data.status}: ${data.error_message}` : String(data.status));
  }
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

  const key = getServerKey();
  if (!key) {
    console.error("[backfill-location-coords] No server-side Google key. Set the GOOGLE_API_KEY secret.");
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