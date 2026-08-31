/**
 * invokeFunction — the ONE way one edge function calls another.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every function-to-function hop in this project has to prove to the callee
 * that it IS the service role. Until now each call site did that by handing the
 * job to supabase-js: build a client with SUPABASE_SERVICE_ROLE_KEY, then call
 * `client.functions.invoke(...)` and trust the library to put the key on the
 * wire as the Bearer token.
 *
 * That trust was misplaced, and it broke silently. supabase-js was imported
 * UNPINNED (`@supabase/supabase-js@2`), so the deployed version moved on its
 * own. From 2.112.x the functions client is constructed with
 * `{ omitApiKeyAsBearer: true }` and refuses to fall back to the API key as the
 * Bearer when that key is a NEW-FORMAT key:
 *
 *     isNewApiKey = key.startsWith("sb_publishable_") || key.startsWith("sb_secret_")
 *
 * This project uses new-format keys. requireTenant's client is built with an
 * `sb_secret_` service-role key, `persistSession: false`, and never signs in —
 * so there is no session token AND no key fallback. `functions.invoke()` sent
 * `apikey` and NO Authorization header at all.
 *
 * send-transactional-email's gate accepts a service-role Bearer, a
 * service_role JWT, or the `x-email-secret` shared secret. With no
 * Authorization header and no secret configured, all three fail and it returns
 * 401 BEFORE its first `email_send_log` insert. That is why no row has ever
 * existed for quote-portal-link, autopay-link, visit-report or
 * missed-visits-internal: months of outbound email that never left, and no
 * trace of it anywhere.
 *
 * Only the FUNCTIONS hop was affected. The PostgREST fetch does not pass
 * `omitApiKeyAsBearer`, which is why every database read in those same
 * functions kept working and only the call to the next function broke.
 *
 * WHAT THIS FIXES, AND HOW
 *   1. THE HEADER IS OURS. A raw `fetch` with an explicit
 *      `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>`. No library decides
 *      whether the credential goes on the wire, so no library upgrade can take
 *      it back off. This is the shape send-payment-receipt already uses — the
 *      one approach in this codebase that is demonstrably working today.
 *   2. THE ERROR IS REAL. `functions.invoke` collapses every non-2xx into a
 *      single opaque `FunctionsHttpError` with no status and no body. That is
 *      the single biggest reason this stayed invisible: a 401 at the next hop
 *      arrived here as "FunctionsHttpError", which reads like a transport
 *      hiccup. This returns the callee's STATUS and its RESPONSE BODY, and logs
 *      both before returning.
 *   3. A 200 THAT SAYS "no" IS NOT SUCCESS. send-transactional-email can answer
 *      200 with `{ error: ... }`. `ok` is false for that too.
 *
 * Pinning the imports (done in the same change) is the belt to this braces. It
 * is not a substitute: the correctness of the hop must not depend on which
 * version of a third-party client happens to be resolved at deploy time.
 */

/** What a hop returns. `ok` is the only thing a call site needs to branch on. */
export interface FunctionCallResult<T = unknown> {
  /** True only for a 2xx whose body does not carry an `error` field. */
  ok: boolean;
  /** The callee's HTTP status. 0 means the request never completed. */
  status: number;
  /** Parsed JSON body, or null when the body was empty or not JSON. */
  data: T | null;
  /** The raw body text, truncated. Kept so a non-JSON error page is still readable. */
  bodyText: string;
  /** Null on success. On failure: a sentence naming the callee, its status, and its body. */
  error: string | null;
}

/** Bodies are logged and echoed into error strings; a runaway one helps nobody. */
const MAX_BODY_CHARS = 2000;

function clip(text: string): string {
  return text.length > MAX_BODY_CHARS
    ? `${text.slice(0, MAX_BODY_CHARS)}… (${text.length} chars)`
    : text;
}

/**
 * Call another edge function in THIS project as the service role.
 *
 * @param functionName Slug under `/functions/v1/`. A literal, never user input.
 * @param body         JSON-serialisable request body.
 * @param opts.headers Extra headers. Applied FIRST, so they can add to the
 *                     request but can never blank the Authorization the whole
 *                     helper exists to guarantee.
 * @param opts.label   Prefix for log lines. Defaults to the callee's name.
 *
 * Never throws. A DNS failure, a timeout and a 500 all come back as
 * `{ ok: false }` with something readable in `error`, because a hop that
 * throws from inside a `try` that was only ever catching JSON errors is how
 * the previous version of this lost its status code.
 */
export async function invokeFunction<T = unknown>(
  functionName: string,
  body: unknown,
  opts?: { headers?: Record<string, string>; label?: string },
): Promise<FunctionCallResult<T>> {
  const label = opts?.label ?? functionName;

  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  // Fail loudly rather than sending an unauthenticated request that comes back
  // as a bare 401 nobody can explain. That misdiagnosis is this whole bug.
  if (!base || !serviceKey) {
    const error = !base
      ? "SUPABASE_URL is not configured"
      : "SUPABASE_SERVICE_ROLE_KEY is not configured";
    console.error(`[invoke ${label}] ${error}; the call was not attempted`);
    return { ok: false, status: 0, data: null, bodyText: "", error };
  }

  const headers: Record<string, string> = {
    ...(opts?.headers ?? {}),
    "Content-Type": "application/json",
    // THE POINT OF THIS FILE. Set here, explicitly, from env — not derived by a
    // client library from a key it may or may not decide to forward.
    Authorization: `Bearer ${serviceKey}`,
    // The gateway wants an api key of its own; the Bearer alone is not enough.
    apikey: serviceKey,
  };

  // send-transactional-email accepts EITHER a service-role bearer or this shared
  // secret. Sending both when both exist means the hop survives the service-role
  // key changing format again — which is the class of failure that caused this.
  // It is only ever sent to a function in this same project, behind the same
  // gateway, so it crosses no trust boundary the service-role key does not.
  const sharedSecret = Deno.env.get("TRANSACTIONAL_EMAIL_SECRET");
  if (sharedSecret) headers["x-email-secret"] = sharedSecret;

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/functions/v1/${functionName}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[invoke ${label}] ${functionName} was unreachable`, { error: message });
    return {
      ok: false,
      status: 0,
      data: null,
      bodyText: "",
      error: `${functionName} was unreachable: ${message}`,
    };
  }

  const bodyText = clip(await upstream.text().catch(() => ""));
  let data: T | null = null;
  try {
    data = bodyText ? (JSON.parse(bodyText) as T) : null;
  } catch {
    // Not JSON. `bodyText` still carries whatever the gateway said, which for a
    // 401 at the edge is often a plain-text reason and is the useful part.
    data = null;
  }

  if (!upstream.ok) {
    // STATUS AND BODY, both, every time. This line is the one that would have
    // ended the investigation months ago.
    console.error(`[invoke ${label}] ${functionName} returned HTTP ${upstream.status}`, {
      status: upstream.status,
      body: bodyText || "<empty>",
    });
    return {
      ok: false,
      status: upstream.status,
      data,
      bodyText,
      error: `${functionName} returned HTTP ${upstream.status}: ${bodyText || "<empty body>"}`,
    };
  }

  // A 200 can still carry a refusal — send-transactional-email answers that way
  // for a bad template name. `reason: "email_suppressed"` is NOT an error and is
  // deliberately not caught here; the caller decides what a suppression means.
  const embedded = data && typeof data === "object"
    ? (data as { error?: unknown }).error
    : undefined;
  if (embedded !== undefined && embedded !== null && embedded !== false) {
    const message = typeof embedded === "string" ? embedded : JSON.stringify(embedded);
    console.error(`[invoke ${label}] ${functionName} answered 200 but refused`, {
      status: upstream.status,
      body: bodyText,
    });
    return {
      ok: false,
      status: upstream.status,
      data,
      bodyText,
      error: `${functionName} refused the call: ${message}`,
    };
  }

  return { ok: true, status: upstream.status, data, bodyText, error: null };
}
