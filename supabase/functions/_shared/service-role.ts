/**
 * Recognising a scheduler call.
 *
 * pg_cron invokes edge functions over pg_net with the service-role key as a
 * Bearer token. Several functions tried to authenticate that by handing it to
 * `supabase.auth.getUser()`, which CANNOT work: a service-role JWT is not a
 * user token, so getUser() returns no user and the call is rejected. Those
 * functions 401'd on every scheduled run.
 *
 * The failure was invisible from the scheduler. pg_net is asynchronous, so
 * `cron.job_run_details` records "succeeded" as soon as the request is QUEUED —
 * the HTTP status never reaches it. A job could 401 every minute for months and
 * still look healthy. The real status lives in `net._http_response`.
 *
 * This is the pattern that was already working in process-email-queue: read the
 * role claim off the JWT rather than trying to resolve a user from it.
 */

/** Decodes a JWT payload without verifying it. */
function parseJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    // base64url -> base64, then pad to a multiple of 4.
    const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

/**
 * True when the Authorization header carries a service-role credential.
 *
 * NOT a substitute for signature verification. The gateway's `verify_jwt = true`
 * has already rejected anything unsigned by the time this runs; this only
 * decides which *kind* of caller it is. Any function relying on this MUST stay
 * pinned `verify_jwt = true` in config.toml — otherwise an attacker could mint
 * an unsigned token with `{"role":"service_role"}` and walk straight in.
 *
 * Also accepts the raw service-role key by direct comparison: Supabase issues
 * that key as a JWT, but comparing it outright means a future non-JWT key
 * format does not silently break every scheduled job.
 */
export function isServiceRoleCaller(
  authHeader: string | null,
  serviceRoleKey?: string,
): boolean {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;

  const key = serviceRoleKey ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (key) {
    // Constant-time: never let response timing reveal how much of the key matched.
    const a = new TextEncoder().encode(token);
    const b = new TextEncoder().encode(key);
    let diff = a.length ^ b.length;
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i]! ^ b[i]!;
    if (diff === 0) return true;
  }

  return parseJwtClaims(token)?.role === "service_role";
}
