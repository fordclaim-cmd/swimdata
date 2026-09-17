import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { resolveOpenPhoneKey } from "../_shared/openphone.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const QUO_BASE = "https://api.openphone.com";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function toE164(p: string | null | undefined): string | null {
  if (!p) return null;
  if (p.startsWith("+")) return p;
  const digits = p.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

// OpenPhone reports "incoming"/"outgoing"; the comm_direction enum spells them
// "inbound"/"outbound". An unmapped label is dropped rather than guessed — a
// bad enum value fails the entire batch insert, not just its own row.
const DIRECTION: Record<string, "inbound" | "outbound"> = {
  incoming: "inbound",
  inbound: "inbound",
  outgoing: "outbound",
  outbound: "outbound",
};

const firstTo = (to: unknown): string | null =>
  Array.isArray(to) ? (to[0] ?? null) : (typeof to === "string" && to ? to : null);

const allTo = (to: unknown): string[] =>
  Array.isArray(to) ? to : (typeof to === "string" && to ? [to] : []);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // Body is read BEFORE auth so the cron branch can see which tenant it was
    // asked for. Nothing below acts on it until the caller is authorised.
    const body = await req.json().catch(() => ({}));

    const cronSecret = req.headers.get("x-cron-secret");
    const expectedCron = Deno.env.get("CRON_SECRET");
    const isCron = Boolean(expectedCron) && cronSecret === expectedCron;

    // WHICH TENANT.
    //
    // This walks a customer list and writes call/message history against it on
    // a service-role client, which bypasses RLS entirely. It previously had no
    // tenant concept at all: it read `customers` unscoped and unpaged — 1000 of
    // the platform's 1747 rows, spanning every company — and wrote comm rows
    // with no company_id. One tenant's backfill reached straight into another
    // tenant's real customer list.
    //
    // An admin call is scoped to that admin's own company, resolved from
    // profiles rather than from the request body. A cron call has no caller, so
    // it must NAME the company. Each company reads only its own OpenPhone
    // account (see the key lookup below), so there is no "sweep every tenant"
    // default here.
    let companyId: string;
    let supabaseAdmin: SupabaseClient;

    if (isCron) {
      const requested = typeof body.company_id === "string" ? body.company_id.trim() : "";
      if (!requested) {
        return json({ error: "company_id is required for scheduled backfills" }, 400);
      }
      supabaseAdmin = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      const { data: company, error: companyErr } = await supabaseAdmin
        .from("companies")
        .select("id")
        .eq("id", requested)
        .maybeSingle();
      if (companyErr) {
        console.error("company lookup failed", companyErr);
        return json({ error: "Could not resolve company" }, 500);
      }
      if (!company) return json({ error: "Unknown company_id" }, 404);
      companyId = company.id as string;
    } else {
      // Same gate as before — admin only — but it now also yields the company
      // every query below is fenced to.
      const caller = await requireTenant(req, { roles: ["admin"] });
      supabaseAdmin = caller.supabase;
      companyId = caller.companyId;
    }

    // WHICH OPENPHONE ACCOUNT. The key decides whose calls, transcripts and
    // texts come back, so it is the tenant boundary for everything below. This
    // read the platform's one QUO_API_KEY for every company: any tenant's
    // backfill pulled the shared workspace's conversations with that tenant's
    // customers into its own comm tables. A company now reads only through its
    // own key, or the shared key if it owns that account.
    const { data: integration, error: integrationErr } = await supabaseAdmin
      .from("tenant_integrations")
      .select("config")
      .eq("company_id", companyId)
      .eq("provider", "openphone")
      .eq("active", true)
      .limit(1)
      .maybeSingle();
    if (integrationErr) {
      console.error("OpenPhone settings lookup failed", { companyId, error: integrationErr });
      return json({ error: "Could not load this company's OpenPhone settings" }, 500);
    }
    const credential = resolveOpenPhoneKey({
      companyId,
      integrationConfig: integration?.config,
      env: Deno.env,
    });
    if (!credential.ok) {
      if (credential.reason === "not_configured") {
        return json({ error: "OpenPhone is not set up for this company" }, 400);
      }
      throw new Error("QUO_API_KEY not configured");
    }
    const quoHeaders = { Authorization: credential.apiKey, "Content-Type": "application/json" };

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
    // Fenced to one company, and PAGED. A bare .select() is capped at 1000 rows
    // by PostgREST, so the old unpaged read returned 1000 of 1747 platform-wide
    // customers and reported that truncated set as the total — "done" meant
    // "we hit the cap", and which customers made the cut was row order.
    const PAGE = 1000;
    const fetchAllScoped = async (table: string, columns: string) => {
      const rows: any[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabaseAdmin
          .from(table)
          .select(columns)
          .eq("company_id", companyId)
          .not("phone", "is", null)
          .order("id", { ascending: true })
          .range(from, from + PAGE - 1);
        // Throw rather than return partial: a swallowed error here reads as
        // "this tenant has no customers", and the run would report success
        // having backfilled nothing.
        if (error) throw new Error(`${table} read failed: ${error.message}`);
        rows.push(...(data ?? []));
        if ((data?.length ?? 0) < PAGE) break;
      }
      return rows;
    };

    const allPrimary = await fetchAllScoped("customers", "id, phone");
    const allContacts = await fetchAllScoped("customer_contacts", "customer_id, phone");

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
              // comm_calls has no phone_number_id / user_id / recording_url /
              // raw column, and company_id + occurred_at are NOT NULL. Every
              // insert here 42703'd, and the error was captured only as
              // `if (!error) count++` — so the run still returned ok:true with
              // callsUpserted:0. comm_calls is empty on this database because
              // this has never once written a row.
              const direction = DIRECTION[String(c.direction ?? "").toLowerCase()];
              if (!direction) {
                console.error("skipping call with unmapped direction", c.direction);
                continue;
              }
              callRows.push({
                company_id: companyId,
                customer_id: t.customerId,
                openphone_id: c.id,
                direction,
                status: c.status ?? null,
                duration_sec: c.duration ?? null,
                participants: c.participants || [],
                from_number: c.from || null,
                to_number: firstTo(c.to),
                to_numbers: allTo(c.to),
                answered_at: c.answeredAt || null,
                completed_at: c.completedAt || null,
                // When the call happened. `created_at` is when WE recorded it
                // and has its own default; conflating the two backdated our
                // own audit trail.
                occurred_at: c.createdAt,
                recording_path: c.recordingUrl || null,
                customer_phone_normalized: t.e164,
              });
            }
          } else { apiErrors++; }

          // Messages
          const mr = await fetch(`${QUO_BASE}/v1/messages?phoneNumberId=${pnId}&participants[]=${encodeURIComponent(t.e164)}&maxResults=100`, { headers: quoHeaders });
          if (mr.ok) {
            const items = (await mr.json()).data || [];
            for (const m of items) {
              if (new Date(m.createdAt) < sinceDate) continue;
              // Same shape of breakage as comm_calls above, plus `channel`,
              // which is NOT NULL and was never supplied.
              const direction = DIRECTION[String(m.direction ?? "").toLowerCase()];
              if (!direction) {
                console.error("skipping message with unmapped direction", m.direction);
                continue;
              }
              msgRows.push({
                company_id: companyId,
                customer_id: t.customerId,
                openphone_id: m.id,
                channel: "sms",
                direction,
                status: m.status ?? null,
                body: m.text || m.body || null,
                from_number: m.from || null,
                to_number: firstTo(m.to),
                to_numbers: allTo(m.to),
                occurred_at: m.createdAt,
                customer_phone_normalized: t.e164,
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
        const { data: existing, error: existingErr } = await supabaseAdmin
          .from("comm_calls")
          .select("openphone_id")
          .eq("company_id", companyId)
          .in("openphone_id", ids);
        // An empty `existing` means "we have none of these yet" and drives an
        // insert of everything. If that emptiness is actually a failed query,
        // we insert duplicates — so this one cannot be discarded.
        if (existingErr) {
          console.error("comm_calls dedupe read failed", existingErr);
          apiErrors++;
        } else {
          const have = new Set((existing || []).map((r: any) => r.openphone_id));
          const newRows = callRows.filter((r) => !have.has(r.openphone_id));
          if (newRows.length > 0) {
            const { error } = await supabaseAdmin.from("comm_calls").insert(newRows);
            if (error) {
              console.error("comm_calls insert failed", error);
              apiErrors++;
            } else {
              callsUpserted += newRows.length;
              hadData = true;
            }
          }
        }
      }
      if (msgRows.length > 0) {
        const ids = msgRows.map((r) => r.openphone_id);
        const { data: existing, error: existingErr } = await supabaseAdmin
          .from("comm_messages")
          .select("openphone_id")
          .eq("company_id", companyId)
          .in("openphone_id", ids);
        if (existingErr) {
          console.error("comm_messages dedupe read failed", existingErr);
          apiErrors++;
        } else {
          const have = new Set((existing || []).map((r: any) => r.openphone_id));
          const newRows = msgRows.filter((r) => !have.has(r.openphone_id));
          if (newRows.length > 0) {
            const { error } = await supabaseAdmin.from("comm_messages").insert(newRows);
            if (error) {
              console.error("comm_messages insert failed", error);
              apiErrors++;
            } else {
              msgsUpserted += newRows.length;
              hadData = true;
            }
          }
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

    return json({
      ok: true, companyId, days, offset, limit,
      autoPage, processed, timedOut,
      batchSize: processed,
      totalCustomers, nextOffset, done,
      phoneNumbers: phoneNumberIds.length,
      customersWithData, callsUpserted, msgsUpserted, apiErrors,
    });
  } catch (e) {
    if (e instanceof TenantAuthError) {
      // 401 unusable token, 403 not an admin. Replaces the blanket 403 this
      // function used to return for both.
      return json({ error: e.status === 401 ? "Not authenticated" : "Forbidden" }, e.status);
    }
    console.error("backfill error", e);
    return json({ error: e instanceof Error ? e.message : "unknown" }, 500);
  }
});