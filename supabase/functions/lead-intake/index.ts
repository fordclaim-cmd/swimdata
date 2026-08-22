import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-secret",
};

/** Length-safe constant-time string comparison for shared secrets. */
function safeEqualSecret(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.min(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= ea[i]! ^ eb[i]!;
  return diff === 0;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    // --- Shared-secret authentication (supports multiple keys per landing page) ---
    // Accepts LEAD_INTAKE_SECRET (default) and any LEAD_INTAKE_SECRET_<TAG> env vars.
    // The matching key's <TAG> suffix is captured as `matchedSourceTag` to identify origin.
    const authHeader = req.headers.get("x-webhook-secret") || req.headers.get("authorization")?.replace("Bearer ", "");
    let matchedSourceTag: string | null = null;
    let isAuthorized = false;

    if (authHeader) {
      const allEnv = Deno.env.toObject();
      for (const [key, value] of Object.entries(allEnv)) {
        if (!key.startsWith("LEAD_INTAKE_SECRET")) continue;
        // Constant-time compare so response timing cannot probe the secret.
        if (!value || !safeEqualSecret(value, authHeader)) continue;
        isAuthorized = true;
        // Extract suffix tag (e.g. LEAD_INTAKE_SECRET_LISTICLE -> "LISTICLE")
        if (key === "LEAD_INTAKE_SECRET") {
          matchedSourceTag = null; // default key, no tag
        } else {
          matchedSourceTag = key.replace(/^LEAD_INTAKE_SECRET_/, "");
        }
        break;
      }
    }

    if (!isAuthorized) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!body || typeof body !== "object") {
      return new Response(JSON.stringify({ error: "Request body must be a JSON object" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // --- Input sanitization helper ---
    const sanitize = (val: unknown, maxLen = 500): string | null => {
      if (val == null) return null;
      const s = String(val).trim().slice(0, maxLen);
      return s || null;
    };

    // Normalize fields from various sources
    const providedName = sanitize(body.name || body.full_name || body.contact_name ||
      [body.first_name, body.last_name].filter(Boolean).join(" "), 200);

    const email = sanitize(body.email || body.email_address || body.contact_email, 255);
    const phone = sanitize(body.phone || body.phone_number || body.contact_phone || body.telephone, 30);
    const address = sanitize(body.address || body.street_address || body.street, 500);
    const city = sanitize(body.city, 100);
    const state = sanitize(body.state || body.region, 100);
    const zip = sanitize(body.zip || body.zip_code || body.postal_code, 20);
    const notes = sanitize(body.notes || body.message || body.comments || body.description, 2000);

    // --- Pool details (from cost-calculator quote and similar landing pages) ---
    const pool_size = sanitize(body.pool_size, 50);
    const pool_type = sanitize(body.pool_type || body.sanitizer, 50);
    const zone = sanitize(body.zone, 50);
    const has_spa = body.has_spa === true || body.has_spa === "true" || body.has_spa === 1 || body.has_spa === "1";
    const has_screen = body.has_screen === true || body.has_screen === "true" || body.has_screen === 1 || body.has_screen === "1";
    const heavy_debris = body.heavy_debris === true || body.heavy_debris === "true" || body.heavy_debris === 1 || body.heavy_debris === "1";
    const rawLow = body.estimate_low != null && body.estimate_low !== "" ? Number(body.estimate_low) : null;
    const rawHigh = body.estimate_high != null && body.estimate_high !== "" ? Number(body.estimate_high) : null;
    const estimate_low = rawLow != null && Number.isFinite(rawLow) ? rawLow : null;
    const estimate_high = rawHigh != null && Number.isFinite(rawHigh) ? rawHigh : null;

    const poolDetailLines: string[] = [];
    if (pool_size) poolDetailLines.push(`Pool size: ${pool_size}`);
    if (pool_type) poolDetailLines.push(`Pool type: ${pool_type}`);
    if (zone) poolDetailLines.push(`Location: ${zone}`);
    const addons: string[] = [];
    if (has_spa) addons.push("Attached spa");
    if (has_screen) addons.push("Screen enclosure");
    if (heavy_debris) addons.push("Heavy tree / debris load");
    if (addons.length) poolDetailLines.push(`Add-ons: ${addons.join(", ")}`);
    if (estimate_low != null && estimate_high != null) {
      poolDetailLines.push(`Quote estimate: $${estimate_low} - $${estimate_high}/mo`);
    }
    const poolDetailsBlock = poolDetailLines.length
      ? `--- Pool details ---\n${poolDetailLines.join("\n")}`
      : null;

    // Basic email format check
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return new Response(JSON.stringify({ error: "Invalid email format" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Webhook tracking metadata
    const utm_source = sanitize(body.utm_source || body.source, 200);
    const utm_medium = sanitize(body.utm_medium, 200);
    const utm_campaign = sanitize(body.utm_campaign, 200);
    const campaign_name = sanitize(body.campaign_name || body.campaign, 200);
    const ad_name = sanitize(body.ad_name || body.ad, 200);
    const form_name = sanitize(body.form_name, 200) || matchedSourceTag;
    const landing_page_url = sanitize(body.landing_page_url || body.landing_page || body.page_url, 2000);

    // --- Ad click IDs / extended attribution ---
    const gclid = sanitize(body.gclid, 500);
    const fbclid = sanitize(body.fbclid, 500);
    const gbraid = sanitize(body.gbraid, 500);
    const wbraid = sanitize(body.wbraid, 500);
    const msclkid = sanitize(body.msclkid, 500);
    const ttclid = sanitize(body.ttclid, 500);
    const utm_term = sanitize(body.utm_term, 200);
    const utm_content = sanitize(body.utm_content, 200);
    const utm_id = sanitize(body.utm_id, 200);
    const referrer = sanitize(body.referrer || body.referer, 2000);
    const session_id = sanitize(body.session_id, 200);

    // --- Request / submission metadata (stored raw, no length cap for UA) ---
    const trimNoCap = (v: unknown): string | null => {
      if (v == null) return null;
      const s = String(v).trim();
      return s || null;
    };
    const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    const user_agent = trimNoCap(body.user_agent) || req.headers.get("user-agent");
    const ip_address = trimNoCap(body.ip_address) || req.headers.get("cf-connecting-ip") || xff;

    const submittedAtRaw = trimNoCap(body.submitted_at);
    let submitted_at: string | null = null;
    if (submittedAtRaw) {
      const d = new Date(submittedAtRaw);
      submitted_at = isNaN(d.getTime()) ? null : d.toISOString();
    }

    const idempotency_key = sanitize(body.idempotency_key, 200);

    // Spam scoring (numeric) + junk flag (boolean)
    const rawSpam = body.spam_score != null && body.spam_score !== "" ? Number(body.spam_score) : null;
    const spam_score = rawSpam != null && Number.isFinite(rawSpam) ? rawSpam : null;
    const is_junk = body.is_junk === true || body.is_junk === "true" || body.is_junk === 1 || body.is_junk === "1";

    // --- TCPA consent fields (stored raw, no length cap) ---
    const trimOrNull = (v: unknown): string | null => {
      if (v == null) return null;
      const s = String(v).trim();
      return s || null;
    };
    const consent_text = trimOrNull(body.consent_text);
    const consent_source_url = trimOrNull(body.consent_source_url) || landing_page_url;
    const consent_method = trimOrNull(body.consent_method);
    const consent_version = trimOrNull(body.consent_version);
    const consentTsRaw = trimOrNull(body.consent_timestamp);
    let consent_timestamp: string | null = null;
    if (consentTsRaw) {
      const d = new Date(consentTsRaw);
      consent_timestamp = isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    } else if (consent_text) {
      consent_timestamp = new Date().toISOString();
    }
    const forwardedFor = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    const consent_ip = trimOrNull(body.consent_ip) || req.headers.get("cf-connecting-ip") || forwardedFor;
    const consent_user_agent = trimOrNull(body.consent_user_agent) || req.headers.get("user-agent");

    // --- Idempotency short-circuit: if a key is supplied and matches an existing
    //     row, return that row immediately without creating or updating anything. ---
    if (idempotency_key) {
      const { data: dupe } = await supabase
        .from("customers")
        .select("id")
        .eq("idempotency_key", idempotency_key)
        .maybeSingle();
      if (dupe) {
        return new Response(JSON.stringify({
          success: true,
          action: "duplicate",
          customer_id: dupe.id,
          message: "Duplicate submission ignored (idempotency_key match).",
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Determine lead source
    const rawSource = String(body.source || body.lead_source || body.utm_source || body.platform || "webhook").toLowerCase().slice(0, 200);
    let lead_source = "Webhook";
    if (rawSource.includes("facebook") || rawSource.includes("meta") || rawSource.includes("instagram")) {
      lead_source = "Facebook";
    } else if (rawSource.includes("google") || rawSource.includes("gclid")) {
      lead_source = "Google";
    } else if (rawSource.includes("website") || rawSource.includes("wordpress") || rawSource.includes("web") || rawSource.includes("form")) {
      lead_source = "Website";
    } else if (rawSource.includes("organic") || rawSource.includes("referral")) {
      lead_source = "Organic";
    } else if (rawSource.includes("call") || rawSource.includes("phone")) {
      lead_source = "Call";
    } else if (rawSource.includes("zapier")) {
      lead_source = "Zapier";
    } else if (rawSource.includes("n8n")) {
      lead_source = "n8n";
    }

    const finalNotes = poolDetailsBlock
      ? (notes ? `${poolDetailsBlock}\n\n${notes}` : poolDetailsBlock)
      : notes;

    // Check for duplicate by email or phone
    let existingCustomer = null;
    if (email) {
      const { data } = await supabase
        .from("customers")
        .select("id, name")
        .eq("email", email)
        .maybeSingle();
      existingCustomer = data;
    }
    if (!existingCustomer && phone) {
      const { data } = await supabase
        .from("customers")
        .select("id, name")
        .eq("phone", phone)
        .maybeSingle();
      existingCustomer = data;
    }

    if (existingCustomer) {
      const updatePayload: Record<string, unknown> = {
        last_activity_at: new Date().toISOString(),
      };

      if (finalNotes) {
        const { data: current } = await supabase
          .from("customers")
          .select("notes")
          .eq("id", existingCustomer.id)
          .single();
        
        updatePayload.notes = current?.notes
          ? `${current.notes}\n\n--- New submission (${new Date().toISOString()}) ---\n${finalNotes}`
          : finalNotes;
      }

      if (utm_source) updatePayload.utm_source = utm_source;
      if (utm_medium) updatePayload.utm_medium = utm_medium;
      if (utm_campaign) updatePayload.utm_campaign = utm_campaign;
      if (campaign_name) updatePayload.campaign_name = campaign_name;
      if (ad_name) updatePayload.ad_name = ad_name;
      if (form_name) updatePayload.form_name = form_name;
      if (landing_page_url) updatePayload.landing_page_url = landing_page_url;

      // Extended attribution / tracking — only overwrite when a fresh value arrives
      if (gclid) updatePayload.gclid = gclid;
      if (fbclid) updatePayload.fbclid = fbclid;
      if (gbraid) updatePayload.gbraid = gbraid;
      if (wbraid) updatePayload.wbraid = wbraid;
      if (msclkid) updatePayload.msclkid = msclkid;
      if (ttclid) updatePayload.ttclid = ttclid;
      if (utm_term) updatePayload.utm_term = utm_term;
      if (utm_content) updatePayload.utm_content = utm_content;
      if (utm_id) updatePayload.utm_id = utm_id;
      if (referrer) updatePayload.referrer = referrer;
      if (session_id) updatePayload.session_id = session_id;
      if (user_agent) updatePayload.user_agent = user_agent;
      if (ip_address) updatePayload.ip_address = ip_address;
      if (submitted_at) updatePayload.submitted_at = submitted_at;
      if (spam_score != null) updatePayload.spam_score = spam_score;
      if (body.is_junk !== undefined) updatePayload.is_junk = is_junk;
      // idempotency_key: write-once (avoid clobbering an earlier key with a new one)
      if (idempotency_key) {
        const { data: priorKey } = await supabase
          .from("customers")
          .select("idempotency_key")
          .eq("id", existingCustomer.id)
          .single();
        if (!priorKey?.idempotency_key) {
          updatePayload.idempotency_key = idempotency_key;
        }
      }

      // TCPA consent: write-once. Only set if no prior consent recorded.
      const { data: priorConsent } = await supabase
        .from("customers")
        .select("consent_timestamp")
        .eq("id", existingCustomer.id)
        .single();
      if (!priorConsent?.consent_timestamp && consent_text) {
        updatePayload.consent_text = consent_text;
        updatePayload.consent_timestamp = consent_timestamp;
        updatePayload.consent_source_url = consent_source_url;
        updatePayload.consent_ip = consent_ip;
        updatePayload.consent_user_agent = consent_user_agent;
        updatePayload.consent_method = consent_method;
        updatePayload.consent_version = consent_version;
      }

      // Pool quote details — only overwrite if a new value was provided
      if (pool_size) updatePayload.pool_size = pool_size;
      if (pool_type) updatePayload.pool_type = pool_type;
      if (zone) updatePayload.zone = zone;
      if (body.has_spa !== undefined) updatePayload.has_spa = has_spa;
      if (body.has_screen !== undefined) updatePayload.has_screen_enclosure = has_screen;
      if (body.heavy_debris !== undefined) updatePayload.heavy_debris_load = heavy_debris;
      if (estimate_low != null) updatePayload.estimate_low = estimate_low;
      if (estimate_high != null) updatePayload.estimate_high = estimate_high;

      await supabase
        .from("customers")
        .update(updatePayload)
        .eq("id", existingCustomer.id);

      return new Response(JSON.stringify({
        success: true,
        action: "updated",
        customer_id: existingCustomer.id,
        message: `Existing lead updated with new info.`,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Build a unique fallback name when none provided (avoids unique-name constraint collisions)
    const fallbackName = () => {
      if (email) return `Lead - ${email}`;
      if (phone) return `Lead - ${phone}`;
      return `Unknown Lead - ${new Date().toISOString().replace(/[:.]/g, "-")}`;
    };
    const name = providedName || fallbackName();

    // Create new lead
    const { data: newCustomer, error: insertError } = await supabase
      .from("customers")
      .insert({
        name, email, phone, address, city, state, zip,
        notes: finalNotes,
        status: "lead",
        lead_pipeline_status: "lead",
        lead_source,
        utm_source, utm_medium, utm_campaign,
        campaign_name, ad_name, form_name, landing_page_url,
        pool_size, pool_type, zone,
        has_spa, has_screen_enclosure: has_screen, heavy_debris_load: heavy_debris,
        estimate_low, estimate_high,
        consent_text, consent_timestamp, consent_source_url,
        consent_ip, consent_user_agent, consent_method, consent_version,
        gclid, fbclid, gbraid, wbraid, msclkid, ttclid,
        utm_term, utm_content, utm_id, referrer, session_id,
        user_agent, ip_address, submitted_at,
        idempotency_key, spam_score, is_junk,
      })
      .select("id")
      .single();

    if (insertError) {
      console.error("Insert error:", insertError);
      return new Response(JSON.stringify({
        error: "Failed to create lead",
        details: insertError.message,
        code: insertError.code,
        hint: insertError.hint,
      }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({
      success: true,
      action: "created",
      customer_id: newCustomer.id,
      message: "New lead created in pipeline.",
    }), {
      status: 201,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err) {
    console.error("Lead intake error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
