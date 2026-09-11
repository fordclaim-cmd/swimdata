/**
 * The message an edge function actually returned.
 *
 * `supabase.functions.invoke` resolves a non-2xx response to a
 * FunctionsHttpError whose `.message` is the fixed string "Edge Function
 * returned a non-2xx status code". Every function in this repo answers with a
 * JSON body of `{ error }` or `{ error, message }` that says what went wrong,
 * and that body was being thrown away: the paywall showed "The server hit a
 * problem" for a 409 that meant "you already have a subscription" and for a
 * 500 that named the exact Stripe failure. The Response is still attached to
 * the error as `context`; read it.
 */
export async function functionErrorMessage(error: unknown, fallback: string): Promise<string> {
  if (!error) return fallback;
  const ctx = (error as { context?: unknown }).context;
  if (ctx && typeof (ctx as Response).clone === "function") {
    try {
      const body = await (ctx as Response).clone().json();
      const text = body?.message ?? body?.error;
      if (typeof text === "string" && text.trim()) return text;
    } catch {
      /* not JSON, or already consumed: fall through */
    }
  }
  if (error instanceof Error && error.message && !/non-2xx status code/i.test(error.message)) {
    return error.message;
  }
  return fallback;
}
