import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: userErr } = await supabase.auth.getUser();
    if (userErr || !user) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
    const allowed = (roles || []).some((r: any) => r.role === "admin" || r.role === "manager");
    if (!allowed) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = await req.json().catch(() => ({}));
    const days = Math.min(Math.max(Number(body.days) || 30, 1), 90);
    const withInsights = !!body.withInsights;
    const since = new Date(Date.now() - days * 86400_000).toISOString();

    const [{ data: calls }, { data: messages }] = await Promise.all([
      supabase.from("comm_calls")
        .select("id, direction, status, duration_sec, created_at, answered_at, customer_id")
        .gte("created_at", since)
        .limit(5000),
      supabase.from("comm_messages")
        .select("id, direction, body, created_at, customer_id")
        .gte("created_at", since)
        .limit(5000),
    ]);

    const c = calls || [];
    const m = messages || [];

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
    const { data: custRows } = topIds.length
      ? await supabase.from("customers").select("id, name").in("id", topIds)
      : { data: [] as any[] };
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
    };

    let insights: string | null = null;
    if (withInsights) {
      const lovableKey = Deno.env.get("LOVABLE_API_KEY");
      if (!lovableKey) {
        insights = "AI insights unavailable: LOVABLE_API_KEY not configured.";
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
          const aiRes = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Lovable-API-Key": lovableKey },
            body: JSON.stringify({ model: "google/gemini-2.5-flash", messages: [{ role: "user", content: prompt }] }),
          });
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