import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { applySmsOptOutTag, classifySmsConsentKeyword } from "../_shared/sms-consent.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, openphone-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ---------------------------------------------------------------------------
// WHAT WAS WRONG HERE
//
// comm_calls and comm_messages both hold 0 rows on this database, and this is
// why: every write in this file named columns that do not exist. Probed live,
// the old payloads returned
//   400 PGRST204 Could not find the 'phone_number_id' column of 'comm_calls'
//   400 PGRST204 Could not find the 'recording_url' column of 'comm_calls'
//   400 PGRST204 Could not find the 'phone_number_id' column of 'comm_messages'
// comm_calls/comm_messages have no `phone_number_id`, `user_id` or `raw`
// column, and the recording column is `recording_path`, not `recording_url`.
//
// Three further breakages sat behind the column names, none of which the
// column-level audit can see, and all of which would have kept the table empty
// even after the renames:
//   * `direction` is the enum comm_direction (inbound|outbound). OpenPhone
//     sends "incoming"/"outgoing", so every row 22P02'd on the enum.
//   * `.upsert(..., { onConflict: "openphone_id" })` needs a unique index on
//     that column. There is none (the only unique keys are `id` and
//     `(company_id, id)`), so PostgREST answers 42P10. Dedupe is done here by
//     read-then-insert/update instead, matching openphone-backfill.
//   * `company_id` is NOT NULL and defaults to auth_company_id(), which is NULL
//     on this service-role client. A trigger raises 22004 "company_id is
//     required: no tenant session present and none supplied".
//
// `phone_number_id`, `user_id` and the raw payload have nowhere to go: neither
// table has a jsonb column. They are dropped deliberately rather than silently
// — see the handover note recommending a migration if the OpenPhone line and
// agent need to be attributable.
// ---------------------------------------------------------------------------

/** OpenPhone reports "incoming"/"outgoing"; comm_direction spells them
 *  "inbound"/"outbound". An unmapped label is dropped rather than guessed —
 *  a bad enum value fails the whole insert. Mirrors openphone-backfill. */
const DIRECTION: Record<string, "inbound" | "outbound"> = {
  incoming: "inbound",
  inbound: "inbound",
  outgoing: "outbound",
  outbound: "outbound",
};

function toE164(p: string | null | undefined): string | null {
  if (!p) return null;
  if (p.startsWith("+")) return p;
  const digits = p.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

const firstTo = (to: unknown): string | null =>
  Array.isArray(to) ? (to[0] ?? null) : (typeof to === "string" && to ? to : null);

const allTo = (to: unknown): string[] =>
  Array.isArray(to) ? to : (typeof to === "string" && to ? [to] : []);

/** The fields this handler reads off an OpenPhone call/message/transcript
 *  event. Everything optional: the payload shape varies by event type and is
 *  not ours to guarantee. */
interface OpenPhoneEventData {
  id?: string;
  callId?: string;
  direction?: string;
  status?: string;
  duration?: number;
  participants?: string[];
  from?: string;
  to?: string | string[];
  answeredAt?: string;
  completedAt?: string;
  createdAt?: string;
  recordingUrl?: string;
  url?: string;
  media?: { url?: string }[];
  text?: string;
  body?: string;
  dialogue?: { identifier?: string; userId?: string; content?: string; text?: string }[];
}

interface OpenPhoneEvent {
  type?: string;
  data?: OpenPhoneEventData & { object?: OpenPhoneEventData };
}

/** The party that is not us: the caller on an inbound event, the callee on an
 *  outbound one. This is what identifies the customer. */
function counterparty(data: OpenPhoneEventData, direction: "inbound" | "outbound"): string | null {
  return toE164(direction === "inbound" ? data.from : firstTo(data.to));
}

/** comm_calls.transcript is TEXT, not jsonb. Handing it the whole event object
 *  is a type error, so render the dialogue into readable lines. */
function renderTranscript(data: OpenPhoneEventData): string | null {
  const turns = data.dialogue;
  if (!turns?.length) return null;
  return turns
    .map((t) => {
      const who = t?.identifier ?? t?.userId ?? "?";
      const said = t?.content ?? t?.text ?? "";
      return said ? `${who}: ${said}` : null;
    })
    .filter(Boolean)
    .join("\n") || null;
}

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

  let payload: OpenPhoneEvent;
  try { payload = JSON.parse(rawBody) as OpenPhoneEvent; }
  catch { return new Response("bad json", { status: 400, headers: corsHeaders }); }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const type: string = payload.type || "";
  const envelope = payload.data ?? {};
  const data: OpenPhoneEventData = envelope.object ?? envelope;

  // WHICH TENANT.
  //
  // An OpenPhone event carries no company. The whole integration is configured
  // from one platform-wide QUO_API_KEY / OPENPHONE_WEBHOOK_SECRET pair, so the
  // tenant that owns that OpenPhone workspace is configuration, not payload.
  // Fail closed: without it every write below violates the NOT NULL company_id
  // and we would be right back to an empty table.
  const companyId = Deno.env.get("OPENPHONE_COMPANY_ID");
  if (!companyId) {
    console.error("OPENPHONE_COMPANY_ID not configured; cannot attribute event", { type });
    return new Response(JSON.stringify({ error: "webhook not configured" }), {
      status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  /**
   * Best-effort link to a customer. `customers.phone` is stored as typed, so
   * match the handful of shapes a US number is written in rather than assume
   * one. customer_id is nullable — an unmatched call is still worth recording,
   * and openphone-backfill will link it later.
   */
  async function findCustomerId(e164: string | null): Promise<string | null> {
    if (!e164) return null;
    const digits = e164.replace(/\D/g, "").slice(-10);
    if (digits.length !== 10) return null;
    const a = digits.slice(0, 3), b = digits.slice(3, 6), c = digits.slice(6);
    const variants = [e164, digits, `1${digits}`, `(${a}) ${b}-${c}`, `${a}-${b}-${c}`, `${a}.${b}.${c}`];
    const { data: rows, error } = await supabase
      .from("customers")
      .select("id")
      .eq("company_id", companyId)
      .in("phone", variants)
      .limit(2);
    // A discarded error here reads as "no such customer" and files the call
    // against nobody, which is indistinguishable from a genuine unknown caller.
    if (error) {
      console.error("customer lookup failed", { error });
      return null;
    }
    // Two matches is ambiguous; leave it unlinked rather than guess wrong.
    return rows?.length === 1 ? (rows[0].id as string) : null;
  }

  /**
   * Dedupe by (company_id, openphone_id) and then insert or update.
   *
   * NOT an upsert: `onConflict: "openphone_id"` needs a unique index on that
   * column and there isn't one, so PostgREST answers 42P10. OpenPhone sends
   * several events for the same call id (ringing, answered, completed), so
   * "update when we already have it" is required behaviour, not an optimisation.
   *
   * The lookups are written out per table, and the row literals stay at their
   * own `.insert()` / `.update()` call sites below, because `npm run
   * schema:audit` can only check a payload it can resolve statically: a
   * `.from(table)` on a variable, or a row passed in as a parameter, silently
   * drops the query out of the guard. This file is here precisely because
   * nothing was checking it.
   *
   * An empty read drives an INSERT, so if that emptiness were actually a failed
   * query we would duplicate the record instead of updating it. Neither error
   * can be discarded.
   */
  async function existingCallId(openphoneId: string): Promise<string | null> {
    const { data, error } = await supabase
      .from("comm_calls")
      .select("id")
      .eq("company_id", companyId)
      .eq("openphone_id", openphoneId)
      .maybeSingle();
    if (error) throw error;
    return (data?.id as string) ?? null;
  }

  async function existingMessageId(openphoneId: string): Promise<string | null> {
    const { data, error } = await supabase
      .from("comm_messages")
      .select("id")
      .eq("company_id", companyId)
      .eq("openphone_id", openphoneId)
      .maybeSingle();
    if (error) throw error;
    return (data?.id as string) ?? null;
  }

  try {
    if (type.startsWith("call.transcript")) {
      // Transcript completed event. `transcript` is a TEXT column, so the old
      // `transcript: data` handed a whole JSON object to a text field.
      const text = renderTranscript(data);
      if (data.callId && text) {
        const { error } = await supabase.from("comm_calls")
          .update({ transcript: text })
          .eq("company_id", companyId)
          .eq("openphone_id", data.callId);
        if (error) throw error;
      }
    } else if (type.startsWith("call.recording")) {
      const url = data.media?.[0]?.url || data.url;
      if (data.callId && url) {
        const { error } = await supabase.from("comm_calls")
          .update({ recording_path: url })
          .eq("company_id", companyId)
          .eq("openphone_id", data.callId);
        if (error) throw error;
      }
    } else if (type.startsWith("call.")) {
      if (!data.id) {
        console.warn("Ignoring call event with no id, type:", type);
        return new Response(JSON.stringify({ ok: true, skipped: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const direction = DIRECTION[String(data.direction ?? "").toLowerCase()];
      if (!direction) {
        console.error("Ignoring call with unmapped direction", { direction: data.direction, type });
        return new Response(JSON.stringify({ ok: true, skipped: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const e164 = counterparty(data, direction);
      const callRow = {
        company_id: companyId,
        customer_id: await findCustomerId(e164),
        openphone_id: data.id,
        direction,
        status: data.status || null,
        duration_sec: data.duration ?? null,
        participants: data.participants || [],
        from_number: data.from || null,
        to_number: firstTo(data.to),
        to_numbers: allTo(data.to),
        answered_at: data.answeredAt || null,
        completed_at: data.completedAt || null,
        // When the call happened. `created_at` is when WE recorded it and has
        // its own default; conflating the two backdates our own audit trail.
        occurred_at: data.createdAt || new Date().toISOString(),
        recording_path: data.recordingUrl || data.media?.[0]?.url || null,
        customer_phone_normalized: e164,
      };
      const priorCallId = await existingCallId(data.id);
      if (priorCallId) {
        // company_id and openphone_id are re-sent unchanged, which is a no-op:
        // the row was found by exactly those two values.
        const { error } = await supabase.from("comm_calls").update(callRow).eq("id", priorCallId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("comm_calls").insert(callRow);
        if (error) throw error;
      }
    } else if (type.startsWith("message.")) {
      if (!data.id) throw new Error("missing message id");
      const direction = DIRECTION[String(data.direction ?? "").toLowerCase()];
      if (!direction) {
        console.error("Ignoring message with unmapped direction", { direction: data.direction, type });
        return new Response(JSON.stringify({ ok: true, skipped: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const e164 = counterparty(data, direction);
      const messageRow = {
        company_id: companyId,
        customer_id: await findCustomerId(e164),
        openphone_id: data.id,
        // NOT NULL with a default, but be explicit: this endpoint only ever
        // receives SMS/MMS.
        channel: "sms",
        direction,
        status: data.status || null,
        body: data.text || data.body || null,
        from_number: data.from || null,
        to_number: firstTo(data.to),
        to_numbers: allTo(data.to),
        occurred_at: data.createdAt || new Date().toISOString(),
        customer_phone_normalized: e164,
      };
      const priorMessageId = await existingMessageId(data.id);
      if (priorMessageId) {
        const { error } = await supabase.from("comm_messages").update(messageRow).eq("id", priorMessageId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("comm_messages").insert(messageRow);
        if (error) throw error;
      }

      // TCPA/CTIA inbound opt-out / opt-in keyword handling (STOP/UNSUBSCRIBE/START).
      if (direction === "inbound" && messageRow.customer_id) {
        const consent = classifySmsConsentKeyword(messageRow.body);
        if (consent) {
          const { data: cust, error: custReadErr } = await supabase
            .from("customers")
            .select("tags, lead_details")
            .eq("company_id", companyId)
            .eq("id", messageRow.customer_id)
            .maybeSingle();
          if (custReadErr) {
            console.error("[openphone-webhook] failed to read customer for SMS consent update", {
              companyId,
              customerId: messageRow.customer_id,
              error: custReadErr,
            });
          } else if (cust) {
            const nextTags = applySmsOptOutTag(cust.tags as string[] | null, consent.action);
            const priorDetails =
              cust.lead_details && typeof cust.lead_details === "object"
                ? (cust.lead_details as Record<string, unknown>)
                : {};
            const nextDetails = {
              ...priorDetails,
              sms_consent: {
                status: consent.action === "opt_out" ? "opted_out" : "opted_in",
                keyword: consent.keyword,
                phone: e164,
                updated_at: new Date().toISOString(),
              },
            };
            const { error: custUpdateErr } = await supabase
              .from("customers")
              .update({ tags: nextTags, lead_details: nextDetails })
              .eq("company_id", companyId)
              .eq("id", messageRow.customer_id);
            if (custUpdateErr) {
              console.error("[openphone-webhook] failed to persist SMS consent state", {
                companyId,
                customerId: messageRow.customer_id,
                action: consent.action,
                error: custUpdateErr,
              });
            }
          }
        }
      }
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