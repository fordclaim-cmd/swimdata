import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { aiConfig, aiEndpoint, aiHeaders } from "../_shared/ai.ts";
import { publishableKey } from "../_shared/anon-key.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = publishableKey();
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const token = authHeader.replace("Bearer ", "");
    const { data: claimsData, error: claimsError } = await userClient.auth.getClaims(token);
    if (claimsError || !claimsData?.claims) return json({ error: "Unauthorized" }, 401);

    const { report_id } = await req.json();
    if (!report_id || typeof report_id !== "string") return json({ error: "report_id required" }, 400);

    if (!aiConfig()) throw new Error("AI_API_KEY not configured");

    const admin = createClient(supabaseUrl, serviceKey);

    // The caller must be able to see the report (RLS-scoped read).
    //
    // This read IS the tenant gate: everything after it runs on `admin`, which
    // is the service role and bypasses RLS entirely. A discarded error made
    // `visible` null and produced a 404 — the safe direction, but it tells the
    // user their report does not exist when it does, and hides a broken read
    // behind the most ordinary response this function has. The failure is not
    // report-dependent, so a 500 discloses nothing a 404 didn't.
    const { data: visible, error: visibleErr } = await userClient
      .from("customer_reports")
      .select("id")
      .eq("id", report_id)
      .maybeSingle();
    if (visibleErr) {
      console.error("summarize-customer-report: visibility check failed", { report_id, error: visibleErr });
      return json({ error: "Could not verify access to this report" }, 500);
    }
    if (!visible) return json({ error: "Report not found" }, 404);

    // Access is already settled above; this is the fetch. A discarded error
    // still reported "Report not found", so a broken read looked like a
    // deleted report and the user deleted nothing.
    const { data: report, error: reportErr } = await admin
      .from("customer_reports")
      .select("id, title, report_type, source, performed_by, report_date, notes, file_path, file_name, mime_type")
      .eq("id", report_id)
      .maybeSingle();
    if (reportErr) {
      console.error("summarize-customer-report: report fetch failed", { report_id, error: reportErr });
      return json({ error: "Could not load the report" }, 500);
    }
    if (!report) return json({ error: "Report not found" }, 404);
    if (!report.file_path) return json({ error: "Report has no attachment" }, 400);

    await admin.from("customer_reports").update({ ai_status: "pending", ai_error: null }).eq("id", report_id);

    const { data: blob, error: dlErr } = await admin.storage.from("customer-reports").download(report.file_path);
    if (dlErr || !blob) {
      await admin.from("customer_reports").update({ ai_status: "failed", ai_error: "Could not read the attachment" }).eq("id", report_id);
      return json({ error: "Could not read the attachment" }, 500);
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length === 0) {
      await admin.from("customer_reports").update({ ai_status: "failed", ai_error: "Attachment is empty" }).eq("id", report_id);
      return json({ error: "Attachment is empty" }, 400);
    }
    const mime = report.mime_type || blob.type || "application/pdf";
    const b64 = toBase64(bytes);

    const attachmentBlock = mime.startsWith("image/")
      ? { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } }
      : {
          type: "file",
          file: { filename: report.file_name || "report.pdf", file_data: `data:${mime};base64,${b64}` },
        };

    const aiRes = await fetch(aiEndpoint(), {
      method: "POST",
      headers: aiHeaders(),
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          {
            role: "system",
            content:
              "You summarize swimming pool inspection and service reports for a pool service company. Be factual and specific: never invent findings, costs, or measurements that are not in the document. Use plain language a homeowner and an office manager can both understand.",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Summarize this ${report.report_type} report titled "${report.title}"${report.performed_by ? ` performed by ${report.performed_by}` : ""}. Return a short plain-language overview plus bulleted key findings, recommendations, and any cost figures mentioned.`,
              },
              attachmentBlock,
            ],
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "submit_report_summary",
              description: "Submit the structured summary of the report document.",
              parameters: {
                type: "object",
                properties: {
                  summary: {
                    type: "string",
                    description: "3-4 sentence plain-language overview of the report.",
                  },
                  key_points: {
                    type: "array",
                    description:
                      "Bulleted key findings, recommendations, and any costs. Prefix cost bullets with the amount.",
                    items: { type: "string" },
                  },
                },
                required: ["summary", "key_points"],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: "submit_report_summary" } },
      }),
    });

    if (!aiRes.ok) {
      const status = aiRes.status;
      const msg =
        status === 429
          ? "Rate limit exceeded, please try again later."
          : status === 402
          ? "AI credits exhausted. Add funds in Settings > Workspace > Usage."
          : "The AI could not read this document.";
      console.error("AI gateway error", status, await aiRes.text());
      await admin.from("customer_reports").update({ ai_status: "failed", ai_error: msg }).eq("id", report_id);
      return json({ error: msg }, status === 429 || status === 402 ? status : 500);
    }

    const aiData = await aiRes.json();
    const args = aiData.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
    if (!args) {
      await admin.from("customer_reports").update({ ai_status: "failed", ai_error: "No summary returned" }).eq("id", report_id);
      return json({ error: "No summary returned" }, 500);
    }
    const parsed = JSON.parse(args);

    const { data: row, error: upErr } = await admin
      .from("customer_reports")
      .update({
        ai_summary: parsed.summary ?? null,
        ai_key_points: Array.isArray(parsed.key_points) ? parsed.key_points : [],
        ai_status: "complete",
        ai_error: null,
        ai_generated_at: new Date().toISOString(),
      })
      .eq("id", report_id)
      .select("id, ai_summary, ai_key_points, ai_status")
      .single();
    if (upErr) throw upErr;

    return json({ status: "complete", result: row });
  } catch (e) {
    console.error("summarize-customer-report error:", e);
    return json({ error: "An internal error occurred" }, 500);
  }
});
