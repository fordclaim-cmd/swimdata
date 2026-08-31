/**
 * Shared, table-backed rate limiter for the public edge functions.
 *
 * WHY NOT AN IN-MEMORY COUNTER. Supabase edge functions run in short-lived,
 * per-request isolates and several isolates serve one endpoint at a time, so a
 * module-scope Map counts almost nothing. The audit measured this directly:
 * 25 consecutive invalid-token POSTs to client-portal returned 25x 401 and
 * zero 429; 25 consecutive GETs to get-visit-report returned 25x 404 and zero
 * 429. The only state these isolates share is the database, so the counter
 * lives in public.rate_limit_counters and is incremented by the single atomic
 * statement inside public.rate_limit_hit().
 *
 * WHAT GETS STORED. The identity being limited -- a portal token, an IP
 * address -- is SHA-256 hashed here, before the call. The scope is kept in the
 * clear so a row is debuggable. Without that, the limiter table would quietly
 * become a plaintext index of every valid portal token in the product.
 *
 * ORDER OF OPERATIONS AT THE CALL SITE. Limit BEFORE resolving the token. A
 * limiter placed after the lookup turns the 429 into an oracle: "this one got
 * rate limited, so it reached the database, so it was worth checking". For the
 * same reason `rateLimitedResponse` says the same thing to everybody and never
 * names the token, the email, or which rule tripped.
 */

/**
 * Structurally typed so this module does not pin an @supabase/supabase-js
 * version. The three callers import three different builds (npm:...@2,
 * npm:...@2.57.2, esm.sh/...@2) and all of them satisfy this.
 */
export interface RateLimitRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export interface RateLimitRule {
  /**
   * Namespace for the bucket, e.g. "client-portal:ip". Two endpoints keying on
   * the same IP must not share a budget, so this is part of the hashed key.
   */
  scope: string;
  /**
   * The identity being limited. `null` skips the rule -- used when the request
   * carries no usable client IP, where the alternative (one shared "unknown"
   * bucket) would let one abuser lock out every other caller who is also
   * missing the header.
   */
  identity: string | null | undefined;
  /** Requests allowed per window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the offending window rolls over. 0 when allowed. */
  retryAfterSeconds: number;
  /** Scope of the rule that rejected. For LOGS ONLY -- never put it in a body. */
  rejectedBy: string | null;
}

const ALLOWED: RateLimitDecision = { allowed: true, retryAfterSeconds: 0, rejectedBy: null };

async function bucketKey(scope: string, identity: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${scope}|${identity}`),
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  // 128 bits of the digest. Collision risk is irrelevant at this table's size,
  // and a shorter key keeps the primary-key index small.
  return `${scope}:${hex.slice(0, 32)}`;
}

/**
 * Best-effort client IP.
 *
 * The Supabase gateway sets `x-forwarded-for`; the left-most entry is the
 * original client and everything after it is proxy hops. `cf-connecting-ip` is
 * the fallback for the same value. Returns null rather than a placeholder when
 * neither is present -- see the `identity: null` note above.
 *
 * This is spoofable by anyone who can set the header before the gateway does,
 * which is why IP is never the ONLY rule on an endpoint: it is layered with a
 * token- or account-keyed rule, so defeating one still leaves the other.
 */
export function clientIp(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  return cf || null;
}

/**
 * Apply rules in order; the first rejection wins and the rest are not counted.
 *
 * Short-circuiting is deliberate. Once the request is going to be refused,
 * charging it against the remaining buckets would let a flood on one identity
 * drain the budget of an unrelated one that happens to share a rule.
 *
 * FAILS OPEN, LOUDLY. If the counter itself is unreachable the endpoint's own
 * queries are about to fail too -- every one of these functions is a database
 * client -- so refusing here would turn a database blip into a self-inflicted
 * outage on the customer-facing portal without protecting anything that is
 * still reachable. The console.error is the signal that the limiter is off.
 */
export async function enforceRateLimits(
  client: RateLimitRpcClient,
  rules: RateLimitRule[],
): Promise<RateLimitDecision> {
  for (const rule of rules) {
    const identity = rule.identity?.trim();
    if (!identity) continue;

    const key = await bucketKey(rule.scope, identity);
    const { data, error } = await client.rpc("rate_limit_hit", {
      p_bucket: key,
      p_window_seconds: rule.windowSeconds,
      p_max_hits: rule.limit,
    });

    if (error) {
      console.error("[rate-limit] counter unavailable; request allowed through", {
        scope: rule.scope,
        error,
      });
      continue;
    }

    // The function `returns table (...)`, so PostgREST hands back an array of
    // one row. A shape we do not recognise is treated the same as an error:
    // logged, and not used to refuse a legitimate request.
    const row = (Array.isArray(data) ? data[0] : data) as
      | { is_allowed?: boolean; retry_after_seconds?: number }
      | null
      | undefined;
    if (!row || typeof row.is_allowed !== "boolean") {
      console.error("[rate-limit] unexpected counter response; request allowed through", {
        scope: rule.scope,
        data,
      });
      continue;
    }

    if (!row.is_allowed) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Number(row.retry_after_seconds) || 1),
        rejectedBy: rule.scope,
      };
    }
  }

  return ALLOWED;
}

/**
 * The 429 every limited endpoint returns.
 *
 * One message for every caller. It does not say which rule tripped, does not
 * distinguish a real token from a guessed one, and does not vary with whether
 * an email is on file -- a limiter that answers differently for a valid
 * identity is a slower version of the enumeration it was added to stop.
 */
export function rateLimitedResponse(
  decision: RateLimitDecision,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({ error: "Too many requests. Please wait a moment and try again." }),
    {
      status: 429,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        // Floored here as well as in enforceRateLimits. That is not belt and
        // braces for its own sake: this helper is exported and a caller can
        // build a decision by hand, and `Retry-After: 0` tells a client to
        // retry immediately, turning the throttle into a busy-wait against the
        // endpoint it was added to protect.
        "Retry-After": String(Math.max(1, Math.ceil(Number(decision.retryAfterSeconds)) || 1)),
        // Nothing downstream should cache a throttling decision as if it were
        // the endpoint's answer.
        "Cache-Control": "no-store",
      },
    },
  );
}
