import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { aiConfig, aiEndpoint, aiHeaders } from "../_shared/ai.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const MAX_PHOTOS = 6;

function stripBucketPrefix(path: string): { bucket: string; key: string } {
  // photo_url is stored like "location-photos/<location_id>/<file>"
  const idx = path.indexOf("/");
  if (idx === -1) return { bucket: "location-photos", key: path };
  return { bucket: path.slice(0, idx), key: path.slice(idx + 1) };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const token = authHeader.replace("Bearer ", "");
    const { data: claimsData, error: claimsError } = await userClient.auth.getClaims(token);
    if (claimsError || !claimsData?.claims) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { visit_id } = await req.json();
    if (!visit_id || typeof visit_id !== "string") {
      return new Response(JSON.stringify({ error: "visit_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!aiConfig()) throw new Error("AI_API_KEY not configured");

    // Ownership pre-check under the CALLER's JWT (RLS-scoped). Without this,
    // any authenticated user could enumerate visit UUIDs and run paid vision
    // analysis on — and read QA results for — visits they cannot see.
    const claimsSub = String((claimsData.claims as { sub?: string }).sub ?? "");
    if (claimsSub) {
      const { data: visibleVisit, error: visErr } = await userClient
        .from("visits")
        .select("id")
        .eq("id", visit_id)
        .maybeSingle();
      if (visErr || !visibleVisit) {
        return new Response(JSON.stringify({ error: "Visit not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    const admin = createClient(supabaseUrl, serviceKey);

    // Load visit + photos
    const { data: visit, error: vErr } = await admin
      .from("visits")
      .select("id, location_id")
      .eq("id", visit_id)
      .maybeSingle();
    if (vErr || !visit) {
      return new Response(JSON.stringify({ error: "Visit not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: photos } = await admin
      .from("location_photos")
      .select("id, photo_url, category, caption")
      .eq("visit_id", visit_id)
      .order("created_at", { ascending: false })
      .limit(MAX_PHOTOS);

    if (!photos || photos.length === 0) {
      const { data: row } = await admin
        .from("visit_qa_results")
        .upsert(
          {
            visit_id,
            location_id: visit.location_id,
            photo_count: 0,
            status: "no_photos",
          },
          { onConflict: "visit_id" }
        )
        .select()
        .single();
      return new Response(JSON.stringify({ status: "no_photos", result: row }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Download photos via service role and convert to base64 data URLs
    const imageContents: Array<Record<string, unknown>> = [];
    for (const p of photos) {
      const { bucket, key } = stripBucketPrefix(p.photo_url);
      const { data: blob, error: dlErr } = await admin.storage.from(bucket).download(key);
      if (dlErr || !blob) {
        console.error("download failed", p.photo_url, dlErr?.message);
        continue;
      }
      const arr = new Uint8Array(await blob.arrayBuffer());
      // base64 encode
      let bin = "";
      for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
      const b64 = btoa(bin);
      const mime = blob.type || "image/jpeg";
      imageContents.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${b64}` },
      });
    }

    if (imageContents.length === 0) {
      return new Response(JSON.stringify({ error: "Could not load any photos" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const model = "google/gemini-2.5-flash";
    const aiRes = await fetch(aiEndpoint(), {
      method: "POST",
      headers: aiHeaders(),
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              "You are a senior pool service quality auditor reviewing photos taken by a technician at the end of a pool maintenance visit. Be conservative: only flag issues you can clearly see. Shadows, reflections, and normal pool surface patterns are NOT debris. Score honestly. Use the tool to return your structured analysis.",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Review these ${imageContents.length} photo(s) from the visit and assess the work quality. If a test strip is visible, read it. If equipment gauges (filter PSI, salt cell readout, heater display) are visible, capture them in equipment_issues with the reading and whether it indicates a problem.`,
              },
              ...imageContents,
            ],
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "submit_visit_qa",
              description: "Submit structured QA analysis of the visit photos.",
              parameters: {
                type: "object",
                properties: {
                  overall_score: {
                    type: "integer",
                    minimum: 1,
                    maximum: 5,
                    description: "1 = unacceptable, 3 = acceptable, 5 = excellent",
                  },
                  water_clarity: {
                    type: "string",
                    enum: ["clear", "slightly_cloudy", "cloudy", "green", "unknown"],
                  },
                  visible_debris: { type: "boolean" },
                  debris_severity: {
                    type: "string",
                    enum: ["none", "minor", "major", "unknown"],
                  },
                  equipment_issues: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        item: { type: "string" },
                        reading: { type: "string" },
                        concern: { type: "string" },
                      },
                      required: ["item"],
                      additionalProperties: false,
                    },
                  },
                  test_strip_detected: { type: "boolean" },
                  test_strip_readings: {
                    type: "object",
                    properties: {
                      free_chlorine: { type: "string" },
                      total_chlorine: { type: "string" },
                      ph: { type: "string" },
                      total_alkalinity: { type: "string" },
                      cyanuric_acid: { type: "string" },
                      hardness: { type: "string" },
                    },
                    additionalProperties: false,
                  },
                  flags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Short flag tags for admin review",
                  },
                  tech_coaching_notes: {
                    type: "string",
                    description:
                      "1-3 sentences for the technician on what to improve next time, or empty if work looks great.",
                  },
                },
                required: [
                  "overall_score",
                  "water_clarity",
                  "visible_debris",
                  "debris_severity",
                  "equipment_issues",
                  "test_strip_detected",
                  "flags",
                  "tech_coaching_notes",
                ],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: "submit_visit_qa" } },
      }),
    });

    if (!aiRes.ok) {
      if (aiRes.status === 429) {
        return new Response(
          JSON.stringify({ error: "Rate limit exceeded, please try again later." }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (aiRes.status === 402) {
        return new Response(
          JSON.stringify({
            error: "AI credits exhausted. Add funds in Settings > Workspace > Usage.",
          }),
          { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const txt = await aiRes.text();
      console.error("AI gateway error", aiRes.status, txt);
      throw new Error(`AI gateway error ${aiRes.status}`);
    }

    const aiData = await aiRes.json();
    const toolCall = aiData.choices?.[0]?.message?.tool_calls?.[0];
    if (!toolCall?.function?.arguments) {
      await admin.from("visit_qa_results").upsert(
        {
          visit_id,
          location_id: visit.location_id,
          photo_count: imageContents.length,
          model,
          status: "failed",
          error: "no tool call returned",
          raw_response: aiData,
        },
        { onConflict: "visit_id" }
      );
      return new Response(JSON.stringify({ error: "No analysis returned" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const parsed = JSON.parse(toolCall.function.arguments);

    const { data: row, error: insErr } = await admin
      .from("visit_qa_results")
      .upsert(
        {
          visit_id,
          location_id: visit.location_id,
          photo_count: imageContents.length,
          model,
          overall_score: parsed.overall_score ?? null,
          water_clarity: parsed.water_clarity ?? null,
          visible_debris: parsed.visible_debris ?? null,
          debris_severity: parsed.debris_severity ?? null,
          equipment_issues: parsed.equipment_issues ?? [],
          test_strip_detected: parsed.test_strip_detected ?? false,
          test_strip_readings: parsed.test_strip_readings ?? null,
          flags: parsed.flags ?? [],
          tech_coaching_notes: parsed.tech_coaching_notes ?? null,
          raw_response: parsed,
          status: "complete",
          error: null,
          dismissed_at: null,
          dismissed_by: null,
          dismissed_reason: null,
        },
        { onConflict: "visit_id" }
      )
      .select()
      .single();

    if (insErr) {
      console.error("upsert error", insErr);
      throw insErr;
    }

    return new Response(JSON.stringify({ status: "complete", result: row }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("analyze-visit-photos error:", e);
    return new Response(
      JSON.stringify({ error: "An internal error occurred" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});