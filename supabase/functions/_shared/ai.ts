/**
 * Provider-neutral AI gateway for edge functions.
 *
 * Reads two env secrets (set via `supabase secrets set`):
 *   AI_API_KEY    – API key for the chosen provider (required)
 *   AI_BASE_URL   – OpenAI-compatible base URL.
 *                   Default: https://openrouter.ai/api/v1
 *                   Other options: https://api.openai.com/v1,
 *                   https://api.anthropic.com/v1 (compat), etc.
 *
 * All call sites speak the OpenAI /chat/completions shape, so switching
 * providers is a matter of changing these two secrets — no code changes.
 */
export const AI_DEFAULT_MODEL = "google/gemini-2.5-flash";

export function aiConfig(): { baseUrl: string; apiKey: string } | null {
  const apiKey = Deno.env.get("AI_API_KEY");
  if (!apiKey) return null;
  const baseUrl = (
    Deno.env.get("AI_BASE_URL") ?? "https://openrouter.ai/api/v1"
  ).replace(/\/+$/, "");
  return { baseUrl, apiKey };
}

/** POST to the configured provider's /chat/completions endpoint. */
export async function aiChat(body: Record<string, unknown>): Promise<Response> {
  const cfg = aiConfig();
  if (!cfg) {
    return new Response(
      JSON.stringify({ error: "AI_API_KEY not configured" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
  return fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/** For call sites that keep a raw fetch(...) shape. */
export function aiEndpoint(): string {
  const cfg = aiConfig();
  return cfg ? `${cfg.baseUrl}/chat/completions` : "";
}

/** Auth headers for fetch(aiEndpoint(), ...) call sites. */
export function aiHeaders(): Record<string, string> {
  const cfg = aiConfig();
  if (!cfg) throw new Error("AI_API_KEY not configured");
  return {
    Authorization: `Bearer ${cfg.apiKey}`,
    "Content-Type": "application/json",
  };
}
