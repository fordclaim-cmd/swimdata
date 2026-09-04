import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { aiConfig, aiEndpoint, aiHeaders } from "../_shared/ai.ts";
import { publishableKey } from "../_shared/anon-key.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // JWT Authentication
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      publishableKey(),
      { global: { headers: { Authorization: authHeader } } }
    );

    const token = authHeader.replace("Bearer ", "");
    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims(token);
    if (claimsError || !claimsData?.claims) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!aiConfig()) throw new Error("AI_API_KEY is not configured");

    const { imageBase64 } = await req.json();
    if (!imageBase64 || typeof imageBase64 !== "string") {
      return new Response(JSON.stringify({ error: "No image provided" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // Payload cap: the client compresses to ~1600px JPEG (well under 2 MB).
    // Anything larger is abuse of the paid vision endpoint, not real traffic.
    if (imageBase64.length > 4 * 1024 * 1024) {
      return new Response(JSON.stringify({ error: "Image too large" }), {
        status: 413,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // Only inline data URLs are accepted — a remote URL here would make this
    // function an SSRF-by-proxy through the AI gateway's fetcher.
    if (!imageBase64.startsWith("data:image/")) {
      return new Response(JSON.stringify({ error: "imageBase64 must be an inline data:image/* payload" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const response = await fetch(
      aiEndpoint(),
      {
        method: "POST",
        headers: aiHeaders(),
        body: JSON.stringify({
          model: "google/gemini-2.5-flash",
          messages: [
            {
              role: "system",
              content:
                [
                  "You are a pool equipment identification expert. Analyze the photo (equipment pad, data plates, labels) and identify the pool equipment visible.",
                  "Read data plates/nameplates carefully and transcribe every rating you can see: horsepower, voltage, amperage, RPM/speed, BTU, filter square footage, salt cell plate count/output, capacity, model, serial, manufacture date/year.",
                  "CRITICAL RULES:",
                  "1. One entry per physical device. A pump wet-end label and its motor nameplate belong to the SAME pump — return a single pump entry that combines both, never two. Same for a heater cabinet and its compressor plate.",
                  "2. Never return a copyright notice as the manufacture year. '© 2018 Zodiac Pool Systems' is the label design year, not the build date. Only fill `year` from a real manufacture date or date code; otherwise omit it and mention the copyright in notes.",
                  "3. If a label shows a family/spec table listing several models side by side (e.g. C900 / C1200 / C1750), do NOT guess — omit `model` and note that the model identifier was not captured.",
                  "4. Never invent values. Omit any field that is not legible; if a value is partly obscured, omit it rather than guessing the missing characters.",
                  "5. Note anything that blocks sizing: unreadable pipe size, missing pool dimensions/volume, illegible pressure gauge.",
                ].join(" "),
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Identify all pool equipment in this photo and return every specification you can read from labels or data plates.",
                },
                {
                  type: "image_url",
                  image_url: { url: imageBase64 },
                },
              ],
            },
          ],
          tools: [
            {
              type: "function",
              function: {
                name: "identify_equipment",
                description:
                  "Return identified pool equipment from the photo",
                parameters: {
                  type: "object",
                  properties: {
                    equipment: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          name: {
                            type: "string",
                            description:
                              "Equipment name/type (e.g. Variable Speed Pump, Sand Filter, Salt Chlorinator, Heater)",
                          },
                          equipment_type: {
                            type: "string",
                            enum: ["pump", "filter", "heater", "salt_cell", "automation", "cleaner", "other"],
                            description: "Normalized equipment category",
                          },
                          brand: {
                            type: "string",
                            description:
                              "Brand/manufacturer if identifiable (e.g. Pentair, Hayward, Jandy)",
                          },
                          model: {
                            type: "string",
                            description: "Model name/number if visible",
                          },
                          serial_number: {
                            type: "string",
                            description: "Serial number if visible",
                          },
                          horsepower: {
                            type: "string",
                            description: "Horsepower / total HP rating as printed (e.g. 1.5 HP, 2.7 THP)",
                          },
                          voltage: {
                            type: "string",
                            description: "Voltage rating as printed (e.g. 115/230V)",
                          },
                          amperage: {
                            type: "string",
                            description: "Amperage rating as printed (e.g. 12.0/6.0 A)",
                          },
                          speed_type: {
                            type: "string",
                            description: "Speed type or RPM (e.g. Variable Speed, Single Speed, 3450 RPM)",
                          },
                          size: {
                            type: "string",
                            description: "Size/capacity (e.g. 420 sq ft filter, 400k BTU heater, 40k gal salt cell)",
                          },
                          year: {
                            type: "string",
                            description: "Manufacture year or date code if visible",
                          },
                          specs: {
                            type: "array",
                            description: "Any other readable ratings from the data plate",
                            items: {
                              type: "object",
                              properties: {
                                label: { type: "string" },
                                value: { type: "string" },
                              },
                              required: ["label", "value"],
                              additionalProperties: false,
                            },
                          },
                          condition: {
                            type: "string",
                            enum: [
                              "excellent",
                              "good",
                              "fair",
                              "poor",
                              "unknown",
                            ],
                            description: "Visual condition assessment",
                          },
                          notes: {
                            type: "string",
                            description:
                              "Any additional observations about this equipment",
                          },
                        },
                        required: ["name"],
                        additionalProperties: false,
                      },
                    },
                  },
                  required: ["equipment"],
                  additionalProperties: false,
                },
              },
            },
          ],
          tool_choice: {
            type: "function",
            function: { name: "identify_equipment" },
          },
        }),
      }
    );

    if (!response.ok) {
      if (response.status === 429) {
        return new Response(
          JSON.stringify({ error: "Rate limit exceeded, please try again later." }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (response.status === 402) {
        return new Response(
          JSON.stringify({ error: "AI credits exhausted. Please add funds in Settings > Workspace > Usage." }),
          { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      console.error("AI gateway error:", response.status);
      throw new Error(`AI gateway error: ${response.status}`);
    }

    const data = await response.json();
    const toolCall = data.choices?.[0]?.message?.tool_calls?.[0];

    if (!toolCall?.function?.arguments) {
      return new Response(
        JSON.stringify({ equipment: [], message: "No equipment detected in the image." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const parsed = JSON.parse(toolCall.function.arguments);

    return new Response(JSON.stringify(parsed), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("scan-equipment error:", e);
    return new Response(
      JSON.stringify({ error: "An internal error occurred" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
