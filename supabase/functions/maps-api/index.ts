import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";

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
    Deno.env.get('SUPABASE_ANON_KEY')!,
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
  const now = Date.now();
  const windowMs = 60_000;
  type Hit = { count: number; resetAt: number };
  const g = globalThis as typeof globalThis & { __mapsKeyHits?: Map<string, Hit> };
  if (!g.__mapsKeyHits) g.__mapsKeyHits = new Map();
  const hit = g.__mapsKeyHits.get(callerId);
  if (!hit || hit.resetAt <= now) {
    g.__mapsKeyHits.set(callerId, { count: 1, resetAt: now + windowMs });
  } else {
    hit.count += 1;
    if (hit.count > 60) {
      return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
  }
  // Opportunistic cleanup so the map cannot grow unbounded.
  if (g.__mapsKeyHits.size > 5000) {
    for (const [k, v] of g.__mapsKeyHits) if (v.resetAt <= now) g.__mapsKeyHits.delete(k);
  }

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
  // Default: the HTTP-referrer-restricted browser key (GOOGLE_MAPS_API_KEY).
  // `?fallback=1` is requested only after Google rejects the referrer (native
  // iOS/Android webview origins are not on the allowlist); in that case we
  // hand back the unrestricted key so the map still renders. Both branches
  // require a verified session.
  const wantsFallback = url.searchParams.get('fallback') === '1';
  const browserKey = wantsFallback
    ? (Deno.env.get('GOOGLE_API_KEY') || Deno.env.get('GOOGLE_MAPS_API_KEY'))
    : (Deno.env.get('GOOGLE_MAPS_API_KEY') || Deno.env.get('GOOGLE_API_KEY'));
  return new Response(JSON.stringify({ key: browserKey }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
});
