import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, openphone-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// HMAC-SHA256 verification for OpenPhone webhook signatures.
// OpenPhone sends header `openphone-signature` like: hmac;1;<timestamp>;<base64-signature>
async function verifySignature(rawBody: string, header: string | null, secret: string): Promise<boolean> {
  if (!header || !secret) return false;
  try {
    const parts = header.split(";");
    if (parts.length !== 4) return false;
    const [, , timestamp, providedSig] = parts;
    // Freshness window: reject deliveries older than ±5 minutes so a captured
    // valid request cannot be replayed indefinitely. OpenPhone timestamps are
    // unix seconds.
    const tsSeconds = Number.parseInt(timestamp, 10);
    if (!Number.isFinite(tsSeconds)) return false;
    const skew = Math.abs(Date.now() / 1000 - tsSeconds);
    if (skew > 300) {
      console.error("Rejected stale webhook delivery", { ageSeconds: Math.round(skew) });
      return false;
    }
    const signedData = `${timestamp}.${rawBody}`;
    const secretBytes = Uint8Array.from(atob(secret), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      "raw", secretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedData));
    const computed = btoa(String.fromCharCode(...new Uint8Array(sig)));
    // Constant-time comparison.
    const a = new TextEncoder().encode(computed);
    const b = new TextEncoder().encode(providedSig);
    let diff = a.length ^ b.length;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) diff |= a[i]! ^ b[i]!;
    return diff === 0;
  } catch (e) {
    console.error("Signature verify error:", e);
    return false;
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const rawBody = await req.text();
  const sigHeader = req.headers.get("openphone-signature");
  const secret = Deno.env.get("OPENPHONE_WEBHOOK_SECRET");

  // Require signature verification — fail closed if secret missing.
  if (!secret) {
    console.error("OPENPHONE_WEBHOOK_SECRET not configured");
    return new Response(JSON.stringify({ error: "webhook not configured" }), {
      status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  const valid = await verifySignature(rawBody, sigHeader, secret);
  if (!valid) {
    console.warn("Invalid OpenPhone signature");
    return new Response(JSON.stringify({ error: "invalid signature" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let payload: any;
  try { payload = JSON.parse(rawBody); }
  catch { return new Response("bad json", { status: 400, headers: corsHeaders }); }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const type: string = payload.type || "";
  const data = payload.data?.object || payload.data || {};

  try {
    if (type.startsWith("call.transcript")) {
      // Transcript completed event
      if (data.callId && data.dialogue) {
        const { error } = await supabase.from("comm_calls")
          .update({ transcript: data })
          .eq("openphone_id", data.callId);
        if (error) throw error;
      }
    } else if (type.startsWith("call.recording")) {
      const url = data.media?.[0]?.url || data.url;
      if (data.callId && url) {
        const { error } = await supabase.from("comm_calls")
          .update({ recording_url: url })
          .eq("openphone_id", data.callId);
        if (error) throw error;
      }
    } else if (type.startsWith("call.")) {
      const row = {
        openphone_id: data.id,
        phone_number_id: data.phoneNumberId || null,
        direction: data.direction || "incoming",
        status: data.status || null,
        duration_sec: data.duration ?? null,
        participants: data.participants || [],
        from_number: data.from || null,
        to_numbers: Array.isArray(data.to) ? data.to : (data.to ? [data.to] : []),
        user_id: data.userId || null,
        answered_at: data.answeredAt || null,
        completed_at: data.completedAt || null,
        created_at: data.createdAt || new Date().toISOString(),
        recording_url: data.recordingUrl || data.media?.[0]?.url || null,
        raw: data,
      };
      if (!row.openphone_id) {
        console.warn("Ignoring call event with no id, type:", type);
        return new Response(JSON.stringify({ ok: true, skipped: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { error } = await supabase.from("comm_calls").upsert(row, { onConflict: "openphone_id" });
      if (error) throw error;
    } else if (type.startsWith("message.")) {
      const row = {
        openphone_id: data.id,
        phone_number_id: data.phoneNumberId || null,
        direction: data.direction || "incoming",
        status: data.status || null,
        body: data.text || data.body || null,
        from_number: data.from || null,
        to_numbers: Array.isArray(data.to) ? data.to : (data.to ? [data.to] : []),
        user_id: data.userId || null,
        created_at: data.createdAt || new Date().toISOString(),
        raw: data,
      };
      if (!row.openphone_id) throw new Error("missing message id");
      const { error } = await supabase.from("comm_messages").upsert(row, { onConflict: "openphone_id" });
      if (error) throw error;
    } else {
      console.log("Ignored event type:", type);
    }
  } catch (e) {
    console.error("Webhook processing error:", e, "type:", type);
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ ok: true }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});