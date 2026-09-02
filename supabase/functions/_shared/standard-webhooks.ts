/**
 * Standard Webhooks signature verification.
 *
 * Replaces `npm:@lovable.dev/webhooks-js`. This project has no relationship
 * with that platform and must not call, depend on, or be reachable from it.
 *
 * One verifier covers both inbound webhook sources we have:
 *   - Supabase Auth "Send Email" hooks  -> `webhook-id/-timestamp/-signature`
 *   - Resend (delivered via Svix)       -> `svix-id/-timestamp/-signature`
 * Svix authored the Standard Webhooks spec, so the two are the same scheme with
 * different header prefixes.
 *
 * Implemented directly on Web Crypto rather than pulling a package: it is about
 * forty lines, and every third-party dependency in the signature-checking path
 * is a supply-chain risk on the one code path whose entire job is to decide
 * whether a request is genuine.
 *
 * Scheme:
 *   signed_content = "{id}.{timestamp}.{body}"
 *   signature      = base64(HMAC-SHA256(secret, signed_content))
 * The signature header may carry several space-separated versioned signatures
 * ("v1,abc v1,def"); a match on ANY current-version entry passes, which is what
 * makes secret rotation possible.
 */

export class WebhookVerificationError extends Error {
  readonly code:
    | "missing_headers"
    | "invalid_timestamp"
    | "stale_timestamp"
    | "invalid_signature"
    | "missing_secret";

  constructor(code: WebhookVerificationError["code"], message: string) {
    super(message);
    this.name = "WebhookVerificationError";
    this.code = code;
  }
}

/** Reads a header under either the `webhook-` or `svix-` prefix. */
function header(headers: Headers, suffix: string): string | null {
  return headers.get(`webhook-${suffix}`) ?? headers.get(`svix-${suffix}`);
}

/**
 * Secrets arrive as `v1,whsec_<base64>`, `whsec_<base64>`, or bare base64.
 * Anything that is not valid base64 is treated as a raw UTF-8 shared secret.
 */
function decodeSecret(secret: string): Uint8Array {
  let s = secret.trim();
  if (s.startsWith("v1,")) s = s.slice(3);
  if (s.startsWith("whsec_")) s = s.slice(6);
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return new TextEncoder().encode(secret);
  }
}

/** Length-safe constant-time comparison. Never short-circuits on content. */
function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.min(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= ea[i]! ^ eb[i]!;
  return diff === 0;
}

/**
 * Throws WebhookVerificationError unless `body` is genuinely signed.
 *
 * Pass the RAW request body exactly as received — re-serialising parsed JSON
 * changes key order and whitespace, and the signature is over the bytes.
 */
export async function verifyStandardWebhook(opts: {
  body: string;
  headers: Headers;
  secret: string;
  /** Replay window. Default 5 minutes, matching the spec's recommendation. */
  toleranceSeconds?: number;
}): Promise<void> {
  const { body, headers, secret, toleranceSeconds = 300 } = opts;

  if (!secret) {
    throw new WebhookVerificationError("missing_secret", "No signing secret configured");
  }

  const id = header(headers, "id");
  const timestamp = header(headers, "timestamp");
  const signature = header(headers, "signature");

  if (!id || !timestamp || !signature) {
    throw new WebhookVerificationError(
      "missing_headers",
      "Missing webhook id, timestamp or signature header",
    );
  }

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    throw new WebhookVerificationError("invalid_timestamp", "Timestamp is not a number");
  }
  // Guards replay of a captured request, and rejects far-future timestamps too.
  const skew = Math.abs(Date.now() / 1000 - ts);
  if (skew > toleranceSeconds) {
    throw new WebhookVerificationError(
      "stale_timestamp",
      `Timestamp is ${Math.round(skew)}s outside the ${toleranceSeconds}s tolerance`,
    );
  }

  const key = await crypto.subtle.importKey(
    "raw",
    // A copy, so the type is Uint8Array<ArrayBuffer>: TS 5.7+ types the
    // generic TypedArray as possibly SharedArrayBuffer-backed, which BufferSource
    // refuses. decodeSecret always builds a plain ArrayBuffer-backed array.
    new Uint8Array(decodeSecret(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));

  // Multiple signatures may be present during a secret rotation.
  const provided = signature.split(" ").filter(Boolean);
  for (const entry of provided) {
    const [version, value] = entry.includes(",") ? entry.split(",", 2) : ["v1", entry];
    if (version !== "v1" || !value) continue;
    if (timingSafeEqual(value, expected)) return;
  }

  throw new WebhookVerificationError("invalid_signature", "No signature matched");
}
