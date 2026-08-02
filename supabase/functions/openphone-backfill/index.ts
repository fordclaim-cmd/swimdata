import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const QUO_BASE = "https://api.openphone.com";

function toE164(p: string | null | undefined): string | null {
  if (!p) return null;
  if (p.startsWith("+")) return p;
  const digits = p.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    const cronSecret = req.headers.get("x-cron-secret");
    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const expectedCron = Deno.env.get("CRON_SECRET");
    let allowed = expectedCron && cronSecret === expectedCron;

    // Auth: admin user OR valid CRON_SECRET. Never trust client-decoded JWT
    // claims — any browser session holds an anon token, so an anon-bypass
    // would let any signed-in user trigger a full backfill (massive write
    // volume on comm_messages/comm_calls).
    if (!allowed && authHeader.startsWith("Bearer ")) {
      const userClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (user) {
        const { data: roles } = await userClient.from("user_roles").select("role").eq("user_id", user.id);
        if ((roles || []).some((r: any) => r.role === "admin")) allowed = true;
      }
    }
    if (!allowed) {
      return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const quoApiKey = Deno.env.get("QUO_API_KEY");
    if (!quoApiKey) throw new Error("QUO_API_KEY not configured");
    const quoHeaders = { Authorization: quoApiKey, "Content-Type": "application/json" };

    const body = await req.json().catch(() => ({}));
    const days = Math.min(Math.max(Number(body.days) || 2, 1), 1000);
    const offset = Math.max(0, Number(body.offset) || 0);
    const limit = Math.min(Math.max(Number(body.limit) || 60, 1), 200);
    // When true, auto-page through ALL customers in this single invocation
    // (with a wall-clock budget so we never blow the function timeout).
    const autoPage = body.autoPage !== false; // default ON
    const maxRuntimeMs = Math.min(Math.max(Number(body.maxRuntimeMs) || 240_000, 10_000), 290_000);
    const startedAt = Date.now();
    const sinceDate = new Date(Date.now() - days * 86400_000);

    // Phone numbers
    const pnRes = await fetch(`${QUO_BASE}/v1/phone-numbers`, { headers: quoHeaders });
    if (!pnRes.ok) throw new Error(`phone-numbers ${pnRes.status}`);
    const phoneNumberIds: string[] = ((await pnRes.json()).data || []).map((p: any) => p.id);

    let callsUpserted = 0, msgsUpserted = 0, apiErrors = 0, customersWithData = 0;
    let processed = 0;
    let currentOffset = offset;
    let totalCustomers = 0;
    let timedOut = false;

    // Build a unified list of (customerId, phone) targets from BOTH the
    // customers table and the customer_contacts table, so secondary
    // contacts (spouse, property manager, etc.) also get their history
    // pulled from OpenPhone.
    const { data: allPrimary } = await supabaseAdmin
      .from("customers")
      .select("id, phone")
      .not("phone", "is", null);
    const { data: allContacts } = await supabaseAdmin
      .from("customer_contacts")
      .select("customer_id, phone")
      .not("phone", "is", null);

    const seen = new Set<string>();
    const allTargets: { customerId: string; e164: string }[] = [];
    for (const c of (allPrimary || [])) {
      const e = toE164(c.phone);
      if (!e) continue;
      const key = `${c.id}|${e}`;
      if (seen.has(key)) continue;
      seen.add(key);
      allTargets.push({ customerId: c.id, e164: e });
    }
    for (const c of (allContacts || [])) {
      const e = toE164(c.phone);
      if (!e || !c.customer_id) continue;
      const key = `${c.customer_id}|${e}`;
      if (seen.has(key)) continue;
      seen.add(key);
      allTargets.push({ customerId: c.customer_id, e164: e });
    }
    totalCustomers = allTargets.length;

    // Page through targets. If autoPage is false, only one batch is processed
    // (preserves the old paginated-button behavior in the admin UI).
    while (true) {
      const batch = allTargets.slice(currentOffset, currentOffset + limit);
      if (batch.length === 0) break;
      const targets = batch;

      for (const t of targets) {
        if (Date.now() - startedAt > maxRuntimeMs) { timedOut = true; break; }
      let hadData = false;
      // Accumulate rows for this target across all phone numbers so we can
      // issue ONE bulk upsert per table instead of one per record (which
      // was causing 33k+ small writes to comm_messages).
      const callRows: any[] = [];
      const msgRows: any[] = [];
      for (const pnId of phoneNumberIds) {
        try {
          // Calls
          const cr = await fetch(`${QUO_BASE}/v1/calls?phoneNumberId=${pnId}&participants[]=${encodeURIComponent(t.e164)}&maxResults=100`, { headers: quoHeaders });
          if (cr.ok) {
            const items = (await cr.json()).data || [];
            for (const c of items) {
              if (new Date(c.createdAt) < sinceDate) continue;
              callRows.push({
                openphone_id: c.id,
                phone_number_id: pnId,
                direction: c.direction,
                status: c.status,
                duration_sec: c.duration ?? null,
                participants: c.participants || [],
                from_number: c.from || null,
                to_numbers: Array.isArray(c.to) ? c.to : (c.to ? [c.to] : []),
                user_id: c.userId || null,
                answered_at: c.answeredAt || null,
                completed_at: c.completedAt || null,
                created_at: c.createdAt,
                recording_url: c.recordingUrl || null,
                raw: c,
              });
            }
          } else { apiErrors++; }

          // Messages
          const mr = await fetch(`${QUO_BASE}/v1/messages?phoneNumberId=${pnId}&participants[]=${encodeURIComponent(t.e164)}&maxResults=100`, { headers: quoHeaders });
          if (mr.ok) {
            const items = (await mr.json()).data || [];
            for (const m of items) {
              if (new Date(m.createdAt) < sinceDate) continue;
              msgRows.push({
                openphone_id: m.id,
                phone_number_id: pnId,
                direction: m.direction,
                status: m.status,
                body: m.text || m.body || null,
                from_number: m.from || null,
                to_numbers: Array.isArray(m.to) ? m.to : (m.to ? [m.to] : []),
                user_id: m.userId || null,
                created_at: m.createdAt,
                raw: m,
              });
            }
          } else { apiErrors++; }
        } catch (e) { console.error("api err", e); apiErrors++; }
      }
      // Bulk upsert (one round-trip per table per target)
      if (callRows.length > 0) {
        // Skip rows we already have — these are write-once historical records,
        // no need to re-upsert on every backfill run.
        const ids = callRows.map((r) => r.openphone_id);
        const { data: existing } = await supabaseAdmin
          .from("comm_calls")
          .select("openphone_id")
          .in("openphone_id", ids);
        const have = new Set((existing || []).map((r: any) => r.openphone_id));
        const newRows = callRows.filter((r) => !have.has(r.openphone_id));
        if (newRows.length > 0) {
          const { error } = await supabaseAdmin.from("comm_calls").insert(newRows);
          if (!error) { callsUpserted += newRows.length; hadData = true; }
        }
      }
      if (msgRows.length > 0) {
        const ids = msgRows.map((r) => r.openphone_id);
        const { data: existing } = await supabaseAdmin
          .from("comm_messages")
          .select("openphone_id")
          .in("openphone_id", ids);
        const have = new Set((existing || []).map((r: any) => r.openphone_id));
        const newRows = msgRows.filter((r) => !have.has(r.openphone_id));
        if (newRows.length > 0) {
          const { error } = await supabaseAdmin.from("comm_messages").insert(newRows);
          if (!error) { msgsUpserted += newRows.length; hadData = true; }
        }
      }
      if (hadData) customersWithData++;
      }

      processed += batch.length;
      currentOffset += batch.length;
      if (timedOut) break;
      if (!autoPage) break;
      if (batch.length < limit) break; // reached the end
    }

    const nextOffset = currentOffset;
    const done = !timedOut && nextOffset >= totalCustomers;

    return new Response(JSON.stringify({
      ok: true, days, offset, limit,
      autoPage, processed, timedOut,
      batchSize: processed,
      totalCustomers, nextOffset, done,
      phoneNumbers: phoneNumberIds.length,
      customersWithData, callsUpserted, msgsUpserted, apiErrors,
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("backfill error", e);
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "unknown" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});