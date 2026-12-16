import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { aiConfig, aiEndpoint, aiHeaders } from "../_shared/ai.ts";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { enforceRateLimits, rateLimitedResponse } from "../_shared/rate-limit.ts";
import { parseTenantStoragePath } from "../_shared/storage-path.ts";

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
    const caller = await requireTenant(req, {
      roles: ["owner", "dispatcher", "office"],
    });
    const admin = caller.supabase;
    const companyId = caller.companyId;

    const rl = await enforceRateLimits(admin, [
      { scope: "summarize-customer-report:user", identity: caller.userId, limit: 20, windowSeconds: 3600 },
      { scope: "summarize-customer-report:company", identity: companyId, limit: 100, windowSeconds: 3600 },
    ]);
    if (!rl.allowed) {
      return rateLimitedResponse(rl, corsHeaders);
    }

    const { report_id } = await req.json();
    if (!report_id || typeof report_id !== "string") return json({ error: "report_id required" }, 400);

    if (!aiConfig()) throw new Error("AI_API_KEY not configured");

    // Fetch report scoped strictly to caller.companyId.
    const { data: report, error: reportErr } = await admin
      .from("customer_reports")
      .select("id, title, report_type, source, performed_by, report_date, notes, file_path, file_name, mime_type")
      .eq("id", report_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (reportErr) {
      console.error("summarize-customer-report: report fetch failed", { report_id, companyId, error: reportErr });
      return json({ error: "Could not load the report" }, 500);
    }
    if (!report) return json({ error: "Report not found" }, 404);
    if (!report.file_path) return json({ error: "Report has no attachment" }, 400);

    const parsedPath = parseTenantStoragePath(
      report.file_path,
      companyId,
      ["customer-reports"],
      { defaultBucket: "customer-reports" },
    );
    if (!parsedPath) {
      console.warn("[summarize-customer-report] rejecting unsafe or cross-tenant file_path", {
        report_id,
        companyId,
      });
      const { error: badPathErr } = await admin
        .from("customer_reports")
        .update({ ai_status: "failed", ai_error: "Invalid attachment path" })
        .eq("id", report_id)
        .eq("company_id", companyId);
      if (badPathErr) console.error("summarize-customer-report: failed to record bad path status", badPathErr);
      return json({ error: "Invalid attachment path" }, 400);
    }

    const { error: pendingErr } = await admin
      .from("customer_reports")
      .update({ ai_status: "pending", ai_error: null })
      .eq("id", report_id)
      .eq("company_id", companyId);
    if (pendingErr) console.error("summarize-customer-report: failed to mark pending", pendingErr);

    const { data: blob, error: dlErr } = await admin.storage
      .from(parsedPath.bucket)
      .download(parsedPath.path);
    if (dlErr || !blob) {
      const { error: dlFailErr } = await admin
        .from("customer_reports")
        .update({ ai_status: "failed", ai_error: "Could not read the attachment" })
        .eq("id", report_id)
        .eq("company_id", companyId);
      if (dlFailErr) console.error("summarize-customer-report: failed to mark download error", dlFailErr);
      return json({ error: "Could not read the attachment" }, 500);
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length === 0) {
      const { error: emptyErr } = await admin
        .from("customer_reports")
        .update({ ai_status: "failed", ai_error: "Attachment is empty" })
        .eq("id", report_id)
        .eq("company_id", companyId);
      if (emptyErr) console.error("summarize-customer-report: failed to mark empty attachment", emptyErr);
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
      const { error: aiFailErr } = await admin
        .from("customer_reports")
        .update({ ai_status: "failed", ai_error: msg })
        .eq("id", report_id)
        .eq("company_id", companyId);
      if (aiFailErr) console.error("summarize-customer-report: failed to mark AI error", aiFailErr);
      return json({ error: msg }, status === 429 || status === 402 ? status : 500);
    }

    const aiData = await aiRes.json();
    const args = aiData.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
    if (!args) {
      const { error: noSumErr } = await admin
        .from("customer_reports")
        .update({ ai_status: "failed", ai_error: "No summary returned" })
        .eq("id", report_id)
        .eq("company_id", companyId);
      if (noSumErr) console.error("summarize-customer-report: failed to mark empty summary", noSumErr);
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
      .eq("company_id", companyId)
      .select("id, ai_summary, ai_key_points, ai_status")
      .single();
    if (upErr) throw upErr;

    return json({ status: "complete", result: row });
  } catch (e) {
    if (e instanceof TenantAuthError) {
      return json({ error: e.message }, e.status);
    }
    console.error("summarize-customer-report error:", e);
    return json({ error: "An internal error occurred" }, 500);
  }
});
