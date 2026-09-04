import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { aiChat, aiConfig } from "../_shared/ai.ts";
import { publishableKey } from "../_shared/anon-key.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/** One page is all PostgREST will ever hand back, whatever `.limit()` asks. */
const PAGE_SIZE = 1000;
/** 25k calls or texts inside a 90-day window; past that the report is capped. */
const MAX_PAGES = 25;

/**
 * Read every matching row, paging past PostgREST's 1000-row ceiling.
 *
 * The two reads below carried `.limit(5000)`, which PostgREST cannot honour --
 * it answers with at most 1000 rows regardless. That is worse than a small
 * report: every number this function returns is a SUM over the rows it got
 * back (total calls, miss rate, after-hours rate, the daily series, the top-15
 * tally), so a truncated read does not produce a visibly short report, it
 * produces a confident wrong one -- "142 calls, 4% missed" for a month that
 * had four thousand.
 *
 * Order by `id`. Range paging is offset paging: `range(1000, 1999)` means
 * "rows 1001-2000 of whatever order the planner picked", and `created_at` is
 * not unique enough to decide where a page ends.
 *
 * Errors are thrown, not discarded. These were `const { data: calls } = await
 * ...`, which on failure leaves `calls` undefined, falls through `|| []`, and
 * renders a report of all zeros -- indistinguishable from a genuinely quiet
 * month. The caller's catch turns a throw into a 500 the UI can show.
 */
async function fetchAllRows<T>(
  label: string,
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) {
      const msg = (error as { message?: string })?.message ?? String(error);
      throw new Error(`comms-report: ${label} read failed: ${msg}`);
    }
    rows.push(...(data || []));
    if ((data?.length ?? 0) < PAGE_SIZE) return { rows, truncated: false };
  }
  console.warn(`comms-report: ${label} hit the ${MAX_PAGES * PAGE_SIZE}-row ceiling; totals are capped`);
  return { rows, truncated: true };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      publishableKey(),
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: userErr } = await supabase.auth.getUser();
    if (userErr || !user) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // This read IS the permission gate. A discarded error would make `roles`
    // null, `allowed` false, and hand a legitimate admin a 403 that says
    // "you may not do this" when the truth is "I could not find out". The
    // direction is safe; the answer is a lie, and a lie that sends an admin
    // hunting through role assignments instead of the database. Separate them.
    const { data: roles, error: rolesErr } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
    if (rolesErr) {
      console.error("comms-report: role lookup failed", { userId: user.id, error: rolesErr });
      return new Response(JSON.stringify({ error: "Could not verify permissions" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const allowed = (roles || []).some((r: any) => r.role === "admin" || r.role === "manager");
    if (!allowed) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = await req.json().catch(() => ({}));
    const days = Math.min(Math.max(Number(body.days) || 30, 1), 90);
    const withInsights = !!body.withInsights;
    const since = new Date(Date.now() - days * 86400_000).toISOString();

    // Scoping note: this client carries the caller's Authorization header, not
    // the service-role key, so RLS fences both reads to the caller's company.
    // There is no explicit .eq("company_id") because there must not be one.
    const [callsPage, messagesPage] = await Promise.all([
      fetchAllRows<any>("comm_calls", (from, to) =>
        supabase.from("comm_calls")
          .select("id, direction, status, duration_sec, created_at, answered_at, customer_id")
          .gte("created_at", since)
          .order("id")
          .range(from, to)),
      fetchAllRows<any>("comm_messages", (from, to) =>
        supabase.from("comm_messages")
          .select("id, direction, body, created_at, customer_id")
          .gte("created_at", since)
          .order("id")
          .range(from, to)),
    ]);

    const c = callsPage.rows;
    const m = messagesPage.rows;
    const truncated = callsPage.truncated || messagesPage.truncated;

    const totalCalls = c.length;
    const inboundCalls = c.filter(x => x.direction === "incoming").length;
    const outboundCalls = totalCalls - inboundCalls;
    const missedCalls = c.filter(x => x.direction === "incoming" && (x.status === "missed" || x.status === "no-answer" || !x.answered_at)).length;
    const totalTalkSec = c.reduce((s, x) => s + (x.duration_sec || 0), 0);
    const avgTalkSec = totalCalls ? Math.round(totalTalkSec / totalCalls) : 0;

    const totalMessages = m.length;
    const inboundMsgs = m.filter(x => x.direction === "incoming").length;
    const outboundMsgs = totalMessages - inboundMsgs;

    const afterHoursCalls = c.filter(x => {
      const h = new Date(x.created_at).getUTCHours() - 4; // approx ET
      const local = ((h % 24) + 24) % 24;
      return local < 8 || local >= 18;
    }).length;

    // Daily series
    const daily: Record<string, { calls: number; texts: number }> = {};
    for (let i = 0; i < days; i++) {
      const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      daily[d] = { calls: 0, texts: 0 };
    }
    c.forEach(x => { const k = x.created_at.slice(0, 10); if (daily[k]) daily[k].calls++; });
    m.forEach(x => { const k = x.created_at.slice(0, 10); if (daily[k]) daily[k].texts++; });
    const dailySeries = Object.entries(daily).sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v }));

    // Top customers
    const tally: Record<string, { calls: number; texts: number }> = {};
    c.forEach(x => { if (x.customer_id) { tally[x.customer_id] = tally[x.customer_id] || { calls: 0, texts: 0 }; tally[x.customer_id].calls++; } });
    m.forEach(x => { if (x.customer_id) { tally[x.customer_id] = tally[x.customer_id] || { calls: 0, texts: 0 }; tally[x.customer_id].texts++; } });
    const topIds = Object.entries(tally).sort((a, b) => (b[1].calls + b[1].texts) - (a[1].calls + a[1].texts)).slice(0, 15).map(([id]) => id);
    // Fifteen ids, so no paging -- but the error is logged rather than dropped:
    // discarding it turned every row of the top-customers table into "Unknown"
    // with nothing anywhere saying why. Names are cosmetic, so this warns and
    // lets the rest of the report through instead of throwing.
    const { data: custRows, error: custErr } = topIds.length
      ? await supabase.from("customers").select("id, name").in("id", topIds)
      : { data: [] as any[], error: null };
    if (custErr) console.warn("comms-report: customer name lookup failed", custErr);
    const nameById = new Map((custRows || []).map((x: any) => [x.id, x.name]));
    const topCustomers = topIds.map(id => ({ id, name: nameById.get(id) || "Unknown", ...tally[id] }));

    const aggregates = {
      days,
      totalCalls, inboundCalls, outboundCalls, missedCalls,
      missedRate: inboundCalls ? Math.round((missedCalls / inboundCalls) * 100) : 0,
      totalTalkSec, avgTalkSec,
      totalMessages, inboundMsgs, outboundMsgs,
      afterHoursCalls,
      afterHoursRate: totalCalls ? Math.round((afterHoursCalls / totalCalls) * 100) : 0,
      dailySeries,
      topCustomers,
      phoneNumberCount: 0, // not tracked locally
      // True only if a tenant ever pushes past MAX_PAGES rows in the window.
      // Present so a capped report says so instead of looking authoritative.
      truncated,
    };

    let insights: string | null = null;
    if (withInsights) {
      const aiCfg = aiConfig();
      if (!aiCfg) {
        insights = "AI insights unavailable: AI_API_KEY not configured.";
      } else {
        const sampleTexts = m.filter(x => x.direction === "incoming").slice(0, 100)
          .map(x => `- ${(x.body || "").slice(0, 200)}`).join("\n");
        const prompt = `You are analyzing communications data for a pool service company over the last ${days} days.

METRICS:
- Calls: ${totalCalls} total (${inboundCalls} in, ${outboundCalls} out, ${missedCalls} missed = ${aggregates.missedRate}% miss rate)
- Texts: ${totalMessages} total (${inboundMsgs} in, ${outboundMsgs} out)
- After-hours: ${afterHoursCalls} calls (${aggregates.afterHoursRate}%)
- Avg talk time: ${avgTalkSec}s

SAMPLE INBOUND TEXTS:
${sampleTexts || "(none)"}

Provide a concise insights report in markdown with:
1. **Top themes** in inbound texts (3-5 bullets)
2. **Sentiment & tone** trends
3. **At-risk signals**
4. **Operational alerts**
5. **Recommended actions** (3-5 concrete next steps)

Under 400 words. Be specific and actionable.`;
        try {
          const aiRes = await aiChat({ model: "google/gemini-2.5-flash", messages: [{ role: "user", content: prompt }] });
          if (aiRes.status === 429) insights = "AI rate limit reached. Try again shortly.";
          else if (aiRes.status === 402) insights = "AI credits exhausted. Add credits in workspace settings.";
          else if (!aiRes.ok) insights = `AI error: ${aiRes.status}`;
          else { const d = await aiRes.json(); insights = d.choices?.[0]?.message?.content || "No insight."; }
        } catch (e) { console.error(e); insights = "Failed to generate AI insights."; }
      }
    }

    return new Response(JSON.stringify({ aggregates, insights }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("comms-report error", err);
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : "unknown" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});