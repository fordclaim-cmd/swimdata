import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { enforceRateLimits, rateLimitedResponse } from '../_shared/rate-limit.ts';
import { publishableKey } from "../_shared/anon-key.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // Proper JWT validation
  const authHeader = req.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    publishableKey(),
    { global: { headers: { Authorization: authHeader } } }
  );

  const token = authHeader.replace('Bearer ', '');
  const { data, error: claimsError } = await supabase.auth.getClaims(token);
  if (claimsError || !data?.claims) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  // Per-user key-issuance budget. The Maps JS key is a *browser* credential
  // that any authenticated session can read here; without a cap a stolen or
  // scripted token could farm keys/requests all day. 60/min per user is far
  // above real app usage (page loads + route screens) and well below anything
  // useful to an abuser.
  const callerId = String((data.claims as { sub?: string }).sub ?? 'unknown');
  // TABLE-BACKED, per user, burst AND sustained. The previous limiter was a
  // Map on globalThis -- the exact shape _shared/rate-limit.ts documents as
  // counting nothing in production, because every request can land on a
  // fresh isolate with an empty Map. Every call here reaches Google on the
  // server key, so an unmetered loop is an unmetered bill.
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const limit = await enforceRateLimits(admin, [
    { scope: 'maps-api:user', identity: callerId, limit: 60, windowSeconds: 60 },
    { scope: 'maps-api:user:hour', identity: callerId, limit: 600, windowSeconds: 3600 },
  ]);
  if (!limit.allowed) return rateLimitedResponse(limit, corsHeaders);
  // Prefer the unrestricted server key; fall back to the legacy (browser-restricted) key.
  const key = Deno.env.get('GOOGLE_API_KEY') || Deno.env.get('GOOGLE_MAPS_API_KEY');
  if (!key) {
    // 503, not 500. A missing key is the normal state of a fresh install, not a
    // fault -- 500 says "this broke" and buries a real crash in the same bucket
    // as "the owner has not pasted a key yet". `configured: false` lets the
    // client show a "Maps not set up" notice instead of an error toast.
    return new Response(
      JSON.stringify({ error: 'Maps key not configured', configured: false }),
      { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '3600' } },
    );
  }

  const url = new URL(req.url);
  const action = url.searchParams.get('action');

  if (action === 'autocomplete') {
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const input = typeof body.input === 'string' ? body.input.trim().slice(0, 200) : '';
    if (!input) {
      return new Response(JSON.stringify({ predictions: [] }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const params = new URLSearchParams({
      input,
      key,
      types: 'address',
      components: 'country:us',
    });
    if (typeof body.sessiontoken === 'string') params.set('sessiontoken', body.sessiontoken);
    const acRes = await fetch(`https://maps.googleapis.com/maps/api/place/autocomplete/json?${params}`);
    const acData = await acRes.json();
    const predictions = (acData.predictions || []).map((p: any) => ({
      place_id: p.place_id,
      description: p.description,
    }));
    return new Response(JSON.stringify({ predictions }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  if (action === 'place-details') {
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const placeId = typeof body.place_id === 'string' ? body.place_id.trim() : '';
    if (!placeId) {
      return new Response(JSON.stringify({ error: 'place_id required' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const params = new URLSearchParams({
      place_id: placeId,
      key,
      fields: 'address_components,geometry,formatted_address',
    });
    if (typeof body.sessiontoken === 'string') params.set('sessiontoken', body.sessiontoken);
    const pdRes = await fetch(`https://maps.googleapis.com/maps/api/place/details/json?${params}`);
    const pdData = await pdRes.json();
    const result = pdData.result;
    if (!result) {
      return new Response(JSON.stringify({ error: 'Place not found' }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    let street_number = '', route = '', city = '', state = '', zip = '';
    const lat = result.geometry?.location?.lat || 0;
    const lng = result.geometry?.location?.lng || 0;
    for (const comp of result.address_components || []) {
      if (comp.types.includes('street_number')) street_number = comp.long_name;
      else if (comp.types.includes('route')) route = comp.long_name;
      else if (comp.types.includes('locality')) city = comp.long_name;
      else if (!city && comp.types.includes('sublocality_level_1')) city = comp.long_name;
      else if (comp.types.includes('administrative_area_level_1')) state = comp.short_name;
      else if (comp.types.includes('postal_code')) zip = comp.long_name;
    }
    const address = [street_number, route].filter(Boolean).join(' ');
    return new Response(JSON.stringify({ address, city, state, zip, lat, lng, formatted_address: result.formatted_address }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  if (action === 'geocode') {
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const address = typeof body.address === 'string' ? body.address.trim().slice(0, 500) : '';
    if (!address) {
      return new Response(JSON.stringify({ error: 'Address is required' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const geoRes = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${key}`);
    const geoData = await geoRes.json();
    
    let city = '', state = '', zip = '', lat = 0, lng = 0;
    if (geoData.results?.length > 0) {
      const result = geoData.results[0];
      lat = result.geometry?.location?.lat || 0;
      lng = result.geometry?.location?.lng || 0;
      for (const comp of result.address_components || []) {
        if (comp.types.includes('locality')) city = comp.long_name;
        else if (!city && comp.types.includes('sublocality_level_1')) city = comp.long_name;
        else if (comp.types.includes('administrative_area_level_1')) state = comp.short_name;
        else if (comp.types.includes('postal_code')) zip = comp.long_name;
      }
    }
    return new Response(JSON.stringify({ city, state, zip, lat, lng }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  if (action === 'directions') {
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const origin = typeof body.origin === 'string' ? body.origin.trim().slice(0, 500) : '';
    const destination = typeof body.destination === 'string' ? body.destination.trim().slice(0, 500) : '';
    const waypoints = Array.isArray(body.waypoints) ? body.waypoints.filter((w: unknown) => typeof w === 'string').map((w: string) => w.slice(0, 500)) : [];

    if (!origin || !destination) {
      return new Response(JSON.stringify({ error: 'origin and destination are required' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const params = new URLSearchParams({
      origin,
      destination,
      key,
      mode: 'driving',
    });
    if (waypoints.length) {
      params.set('waypoints', `optimize:true|${waypoints.join('|')}`);
    }
    const dirRes = await fetch(`https://maps.googleapis.com/maps/api/directions/json?${params}`);
    const dirData = await dirRes.json();
    return new Response(JSON.stringify(dirData), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  // Return API key for Maps JS SDK (only to verified authenticated users).
  //
  // ONLY EVER THE BROWSER-RESTRICTED KEY. `?fallback=1` used to hand back
  // GOOGLE_API_KEY -- the unrestricted SERVER key, the one every Places,
  // Directions and Geocoding call above is made with -- to any session that
  // asked for it, on the theory that native webviews are not on the referrer
  // allowlist. Any signed-in technician could copy their JWT out of the app,
  // GET this endpoint with ?fallback=1, and hold a key usable from any host
  // until it was rotated. And the throttle in front of it was a per-isolate
  // Map, which _shared/rate-limit.ts documents as counting nothing.
  //
  // A server key must never leave the server. If native webviews need a map,
  // the answer is a SEPARATE key restricted by iOS bundle id / Android
  // package + SHA-1, issued in Google Cloud and set as GOOGLE_MAPS_NATIVE_KEY;
  // until that exists the fallback returns the same referrer-restricted key,
  // which is honest: a webview Google refuses gets no map, not a master key.
  const wantsFallback = url.searchParams.get('fallback') === '1';
  const restrictedBrowserKey = Deno.env.get('GOOGLE_MAPS_API_KEY');
  const nativeKey = Deno.env.get('GOOGLE_MAPS_NATIVE_KEY');
  const browserKey = wantsFallback ? (nativeKey || restrictedBrowserKey) : restrictedBrowserKey;
  if (!browserKey) {
    return new Response(JSON.stringify({ error: 'Maps key not configured' }), { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
  return new Response(JSON.stringify({ key: browserKey }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
});
