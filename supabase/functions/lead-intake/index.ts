import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import {
  clientIp,
  enforceRateLimits,
  rateLimitedResponse,
} from "../_shared/rate-limit.ts";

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
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const ip = clientIp(req);

    // ── RATE LIMIT, PART 1: the ceiling on every caller ──
    //
    // This endpoint's only authentication is a shared secret compared in
    // constant time -- good against a timing attack, and no help at all
    // against simply trying values, which is unmetered today. A landing page
    // posts ONE request per form submission, from a server or a browser, so
    // even a campaign converting round the clock is nowhere near a request a
    // second from one source address. 60/minute leaves an ad platform's retry
    // storm untouched and turns "unlimited guesses" into 60.
    const ceiling = await enforceRateLimits(supabase, [
      { scope: "lead-intake:ip", identity: ip, limit: 60, windowSeconds: 60 },
    ]);
    if (!ceiling.allowed) {
      console.warn("[lead-intake] rate limited", { rule: ceiling.rejectedBy });
      return rateLimitedResponse(ceiling, corsHeaders);
    }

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
      // ── RATE LIMIT, PART 2: the budget only a guesser spends ──
      //
      // Counted on FAILURE only, so a landing page holding the right secret
      // never touches it however busy it gets, and the 60/minute ceiling above
      // stays the only rule a legitimate caller can meet. Ten wrong secrets in
      // ten minutes from one address is already nothing a correctly configured
      // form can produce -- it means someone is trying values.
      //
      // The response is deliberately a 429 with the same wording every other
      // limited endpoint uses, NOT "too many failed attempts": telling the
      // caller the failures are what is being counted confirms the secret is
      // wrong, which is the one thing 401 and 429 must agree to keep quiet
      // about.
      const guessing = await enforceRateLimits(supabase, [
        { scope: "lead-intake:failed-auth:ip", identity: ip, limit: 10, windowSeconds: 600 },
      ]);
      if (!guessing.allowed) {
        console.warn("[lead-intake] repeated failed authentication; throttling", {
          rule: guessing.rejectedBy,
        });
        return rateLimitedResponse(guessing, corsHeaders);
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // WHICH TENANT.
    //
    // `customers.company_id` is NOT NULL and defaults to auth_company_id(),
    // which is NULL on this service-role client — a trigger then raises 22004
    // "company_id is required: no tenant session present and none supplied".
    // The tenant cannot come from the request body: the shared secret is the
    // only authentication here, so a body-supplied company_id would let any
    // landing page write leads into any other company. It comes from the
    // matching secret's own configuration instead, which is exactly what the
    // LEAD_INTAKE_SECRET_<TAG> scheme already expresses.
    const companyId =
      (matchedSourceTag ? Deno.env.get(`LEAD_INTAKE_COMPANY_ID_${matchedSourceTag}`) : null) ||
      Deno.env.get("LEAD_INTAKE_COMPANY_ID");
    if (!companyId) {
      // Fail closed and loudly. Returning 200 here would tell the ad platform
      // the lead was captured when nothing was written.
      console.error("[lead-intake] no company configured for this secret", {
        tag: matchedSourceTag ?? "(default)",
      });
      return new Response(JSON.stringify({ error: "Lead intake is not configured for this key" }), {
        status: 503,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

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

    // ------------------------------------------------------------------------
    // WHERE THE EXTRA FIELDS GO.
    //
    // This function used to write 29 columns on INSERT and 33 on UPDATE that
    // `customers` does not have. Probed live, the insert answered
    //   400 PGRST204 Could not find the 'consent_ip' column of 'customers'
    // and PostgREST reports one missing column at a time, so all 29 were
    // rejected the same way: EVERY lead submission failed, on the endpoint the
    // ad spend points at.
    //
    // `customers.lead_details` is a NOT NULL jsonb defaulting to '{}' and is
    // exactly the home for per-submission detail that is not a first-class CRM
    // field. Grouping it keeps everything queryable
    // (`lead_details->'consent'->>'ip'`) without a schema change — and a schema
    // change here would mean DDL on the live database plus a regeneration of
    // the shared generated types, neither of which belongs in a query-shape fix.
    //
    // NOTHING IS DROPPED. In particular the consent block is compliance
    // evidence: consent_text / source_url / ip / user_agent / method / version
    // are all preserved verbatim under lead_details.consent, and
    // `consent_timestamp` stays a real column because it is the write-once
    // sentinel the guards below read.
    // ------------------------------------------------------------------------
    const compact = (o: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

    const attributionDetail = compact({
      landing_page_url, gclid, fbclid, gbraid, wbraid, msclkid, ttclid,
      utm_term, utm_content, utm_id, referrer, session_id,
      user_agent, ip_address, submitted_at,
    });
    const consentDetail = compact({
      text: consent_text,
      source_url: consent_source_url,
      ip: consent_ip,
      user_agent: consent_user_agent,
      method: consent_method,
      version: consent_version,
    });
    const quoteDetail = compact({
      pool_size, pool_type, zone,
      has_spa: body.has_spa !== undefined ? has_spa : null,
      estimate_low, estimate_high,
    });
    const intakeDetail = compact({
      spam_score,
      is_junk: body.is_junk !== undefined ? is_junk : null,
    });

    /** Shallow-merge a sub-object into an existing lead_details blob. */
    const mergeSection = (
      base: Record<string, unknown>,
      key: string,
      patch: Record<string, unknown>,
    ) => {
      if (!Object.keys(patch).length) return;
      const prior = (base[key] && typeof base[key] === "object" ? base[key] : {}) as Record<string, unknown>;
      base[key] = { ...prior, ...patch };
    };

    // --- Idempotency short-circuit: if a key is supplied and matches an existing
    //     row, return that row immediately without creating or updating anything. ---
    if (idempotency_key) {
      const { data: dupe, error: dupeErr } = await supabase
        .from("customers")
        .select("id")
        // Service role bypasses RLS, so the tenant fence has to be written out.
        // Without it an idempotency key could match another company's row and
        // this would return THEIR customer id to this caller.
        .eq("company_id", companyId)
        .eq("idempotency_key", idempotency_key)
        .maybeSingle();
      // The caller (an ad platform or web form) retries on anything that is not
      // a 200, so this guard is the only thing keeping one submission from
      // becoming several lead records with several "new lead" alerts. A
      // discarded error reads as "no match" and creates the duplicate. 503 asks
      // the caller to retry, which is what the idempotency key is FOR.
      if (dupeErr) {
        console.error("[lead-intake] idempotency check failed", { idempotency_key, error: dupeErr });
        return new Response(JSON.stringify({
          success: false,
          error: "Could not verify idempotency key; please retry",
        }), {
          status: 503,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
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

    // Check for duplicate by email or phone.
    //
    // Both reads are fenced to this tenant and both bind their error. Unfenced,
    // a lead for one company matched another company's customer and the update
    // path below then wrote into that other tenant's row. Unbound, a failed read
    // reads as "no duplicate" and creates a second record for a customer we
    // already have.
    let existingCustomer: { id: string; name: string } | null = null;
    if (email) {
      const { data, error } = await supabase
        .from("customers")
        .select("id, name")
        .eq("company_id", companyId)
        .eq("email", email)
        .maybeSingle();
      if (error) {
        console.error("[lead-intake] duplicate-by-email lookup failed", { error });
        return new Response(JSON.stringify({
          success: false,
          error: "Could not check for an existing lead; please retry",
        }), {
          status: 503,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      existingCustomer = data;
    }
    if (!existingCustomer && phone) {
      const { data, error } = await supabase
        .from("customers")
        .select("id, name")
        .eq("company_id", companyId)
        .eq("phone", phone)
        .maybeSingle();
      if (error) {
        console.error("[lead-intake] duplicate-by-phone lookup failed", { error });
        return new Response(JSON.stringify({
          success: false,
          error: "Could not check for an existing lead; please retry",
        }), {
          status: 503,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      existingCustomer = data;
    }

    if (existingCustomer) {
      const updatePayload: Record<string, unknown> = {
        last_activity_at: new Date().toISOString(),
      };

      // ONE read for everything the update path needs to look at first: the
      // notes to append to, the two write-once sentinels, and the jsonb blob to
      // merge into. Every one of those decisions is "write only if the stored
      // value is absent", so a discarded error would read as absent and
      // overwrite the thing the guard exists to protect. On a failed read we
      // touch none of them.
      const { data: current, error: currentErr } = await supabase
        .from("customers")
        .select("notes, idempotency_key, consent_timestamp, lead_details")
        .eq("company_id", companyId)
        .eq("id", existingCustomer.id)
        .single();

      if (currentErr) {
        console.error("[lead-intake] current-row read failed; only last_activity_at will be touched", {
          customerId: existingCustomer.id, error: currentErr,
        });
      } else {
        if (finalNotes) {
          updatePayload.notes = current?.notes
            ? `${current.notes}\n\n--- New submission (${new Date().toISOString()}) ---\n${finalNotes}`
            : finalNotes;
        }

        // idempotency_key: write-once (avoid clobbering an earlier key with a new one)
        if (idempotency_key && !current?.idempotency_key) {
          updatePayload.idempotency_key = idempotency_key;
        }

        // TCPA consent: write-once. Consent is the record that proves this
        // customer agreed to be contacted, including the original timestamp,
        // IP and user agent, and there is no copy anywhere else to restore it
        // from — so a later re-submission never replaces it.
        const writeConsent = !current?.consent_timestamp && Boolean(consent_text);
        if (writeConsent) updatePayload.consent_timestamp = consent_timestamp;

        const merged = {
          ...((current?.lead_details && typeof current.lead_details === "object"
            ? current.lead_details
            : {}) as Record<string, unknown>),
        };
        mergeSection(merged, "attribution", attributionDetail);
        mergeSection(merged, "quote", quoteDetail);
        mergeSection(merged, "intake", intakeDetail);
        if (writeConsent) mergeSection(merged, "consent", consentDetail);
        updatePayload.lead_details = merged;
      }

      if (utm_source) updatePayload.utm_source = utm_source;
      if (utm_medium) updatePayload.utm_medium = utm_medium;
      if (utm_campaign) updatePayload.utm_campaign = utm_campaign;
      if (campaign_name) updatePayload.campaign_name = campaign_name;
      if (ad_name) updatePayload.ad_name = ad_name;
      if (form_name) updatePayload.form_name = form_name;

      // Pool quote details that DO have their own column
      if (body.has_screen !== undefined) updatePayload.has_screen_enclosure = has_screen;
      if (body.heavy_debris !== undefined) updatePayload.heavy_debris_load = heavy_debris;

      // The update itself was fire-and-forget: no error binding at all, so a
      // rejected write still returned `{"success": true, "action": "updated"}`
      // to the ad platform. That response is the only signal the caller gets.
      const { error: updateError } = await supabase
        .from("customers")
        .update(updatePayload)
        .eq("company_id", companyId)
        .eq("id", existingCustomer.id);

      if (updateError) {
        console.error("[lead-intake] update failed", { customerId: existingCustomer.id, error: updateError });
        return new Response(JSON.stringify({
          error: "Failed to update lead",
          details: updateError.message,
          code: updateError.code,
        }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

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
        company_id: companyId,
        name, email, phone, address, city, state, zip,
        notes: finalNotes,
        status: "lead",
        lead_pipeline_status: "lead",
        lead_source,
        utm_source, utm_medium, utm_campaign,
        campaign_name, ad_name, form_name,
        has_screen_enclosure: has_screen, heavy_debris_load: heavy_debris,
        consent_timestamp,
        idempotency_key,
        // Everything without a column of its own — see the note above. Empty
        // sections are omitted so `lead_details` stays readable.
        lead_details: {
          ...(Object.keys(attributionDetail).length ? { attribution: attributionDetail } : {}),
          ...(Object.keys(consentDetail).length ? { consent: consentDetail } : {}),
          ...(Object.keys(quoteDetail).length ? { quote: quoteDetail } : {}),
          ...(Object.keys(intakeDetail).length ? { intake: intakeDetail } : {}),
        },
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
