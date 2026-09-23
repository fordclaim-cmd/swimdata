/**
 * Extract a human-readable error message from a Supabase Edge Function failure.
 *
 * supabase-js wraps non-2xx responses in a FunctionsHttpError whose generic
 * `message` is "Edge Function returned a non-2xx status code". The actual
 * server-side message lives in `error.context` (a Response we have to read).
 * This helper unwraps that body and falls back to the original message if the
 * body can't be parsed.
 */
export async function extractEdgeFunctionError(
  error: unknown,
  data?: unknown,
): Promise<string> {
  // 1. If the function returned 200 with `{ error: "..." }` in the body, use that.
  if (data && typeof data === "object" && "error" in (data as any)) {
    const e = (data as any).error;
    if (typeof e === "string" && e.trim()) return e;
    if (e && typeof e === "object" && typeof e.message === "string") return e.message;
  }

  if (!error) return "Something went wrong";

  // 2. FunctionsHttpError exposes the raw Response on `context`.
  const ctx = (error as any)?.context;
  if (ctx && typeof ctx.json === "function") {
    try {
      const body = await ctx.clone().json();
      if (typeof body === "string" && body.trim()) return body;
      if (body && typeof body === "object") {
        if (typeof body.error === "string" && body.error.trim()) return body.error;
        if (typeof body.message === "string" && body.message.trim()) return body.message;
        if (body.error && typeof body.error === "object" && typeof body.error.message === "string") {
          return body.error.message;
        }
      }
    } catch {
      // not JSON — try text
      try {
        const text = await ctx.clone().text();
        if (text && text.trim()) return text.trim();
      } catch { /* ignore */ }
    }
  }

  // 3. Last resort — the SDK's generic message.
  const msg = (error as any)?.message;
  return typeof msg === "string" && msg.trim()
    ? msg
    : "Something went wrong";
}

/**
 * The JSON body an edge function sent with a non-2xx answer, or null.
 *
 * supabase-js hands back `data: null` for every non-2xx, so a machine-readable
 * flag a function sends WITH its error (refund_charge's
 * `requires_reconciliation`, which means Stripe refunded and the books did not
 * record it) is only reachable on `error.context`. Reading `data` for it finds
 * nothing, and the page reports a failure for money that has already moved.
 * The global wrapper below reads a clone, so the body is still unread here.
 */
export async function edgeFunctionErrorBody(error: unknown): Promise<Record<string, unknown> | null> {
  try {
    const ctx = (error as { context?: Response } | null)?.context;
    if (!ctx || typeof ctx.clone !== "function") return null;
    const body: unknown = await ctx.clone().json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    // Not JSON, or the body was consumed by a caller that did not clone it.
    return null;
  }
}

/**
 * Like `extractEdgeFunctionError`, but also returns the machine-readable
 * `code` an edge function may attach alongside the message.
 *
 * Some failures are not really errors — a tenant that has not finished Stripe
 * Connect onboarding gets a 409 with `code: "not_connected"` so the caller can
 * offer the onboarding link instead of a dead-end toast. The message alone is
 * not enough to branch on without string-matching prose.
 */
export async function extractEdgeFunctionErrorDetails(
  error: unknown,
  data?: unknown,
): Promise<{ message: string; code?: string }> {
  const message = await extractEdgeFunctionError(error, data);

  const codeFrom = (body: unknown): string | undefined => {
    if (body && typeof body === "object" && typeof (body as any).code === "string") {
      return (body as any).code;
    }
    return undefined;
  };

  // 200-with-error-body case.
  const fromData = codeFrom(data);
  if (fromData) return { message, code: fromData };

  const ctx = (error as any)?.context;
  if (ctx && typeof ctx.clone === "function") {
    try {
      return { message, code: codeFrom(await ctx.clone().json()) };
    } catch { /* body already read, or not JSON */ }
  }
  return { message };
}

/**
 * Synchronous variant used by the global `functions.invoke` wrapper.
 * The Response body has already been read into `cached` by then.
 */
export function extractEdgeFunctionErrorSync(
  error: unknown,
  data?: unknown,
  cachedBody?: unknown,
): string {
  if (data && typeof data === "object" && "error" in (data as any)) {
    const e = (data as any).error;
    if (typeof e === "string" && e.trim()) return e;
    if (e && typeof e === "object" && typeof e.message === "string") return e.message;
  }
  if (cachedBody) {
    if (typeof cachedBody === "string" && cachedBody.trim()) return cachedBody;
    if (typeof cachedBody === "object") {
      const b = cachedBody as any;
      if (typeof b.error === "string" && b.error.trim()) return b.error;
      if (typeof b.message === "string" && b.message.trim()) return b.message;
      if (b.error && typeof b.error === "object" && typeof b.error.message === "string") {
        return b.error.message;
      }
    }
  }
  const msg = (error as any)?.message;
  if (typeof msg === "string" && msg.trim() && !/non-2xx status code/i.test(msg)) {
    return msg;
  }
  return "Something went wrong";
}

/**
 * Installs a one-time wrapper around `supabase.functions.invoke` so that any
 * non-2xx response surfaces the server's actual message (e.g. the `error`
 * field in the JSON body) instead of the SDK's generic
 * "Edge Function returned a non-2xx status code".
 *
 * Mutates the returned `error.message` in place so every existing call site
 * (toast({ description: err.message }), throw error, console.error, etc.)
 * gets the readable text automatically — no per-call-site changes needed.
 */
export function installReadableEdgeFunctionErrors(client: {
  functions: { invoke: (...args: any[]) => Promise<{ data: any; error: any }> };
}) {
  const fns = client.functions as any;
  if (fns.__readableErrorsInstalled) return;
  fns.__readableErrorsInstalled = true;

  const original = fns.invoke.bind(fns);
  fns.invoke = async (...args: any[]) => {
    const result = await original(...args);
    const { data, error } = result || {};
    if (!error) return result;

    // Try to read the original Response body (FunctionsHttpError.context).
    let body: unknown = undefined;
    const ctx = (error as any)?.context;
    if (ctx && typeof ctx.clone === "function") {
      try {
        const cloned = ctx.clone();
        try { body = await cloned.json(); }
        catch { body = await ctx.clone().text(); }
      } catch { /* ignore */ }
    }

    const readable = extractEdgeFunctionErrorSync(error, data, body);
    try {
      (error as any).message = readable;
      (error as any).readableMessage = readable;
    } catch { /* frozen — fall through */ }
    return result;
  };
}