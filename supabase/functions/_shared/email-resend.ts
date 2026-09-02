/**
 * Outbound email transport — Resend.
 *
 * Replaces the third-party transport inherited from the scaffold this app was
 * copied from, which routed every tenant's customer mail through an external
 * platform's API. Wrong for a product sold to other pool companies:
 * deliverability, sending reputation and the terms governing the mail all
 * belonged to someone who is not our vendor. This project has no relationship
 * with that platform and must not call it.
 *
 * The queue in `process-email-queue` is unchanged and stays in charge of
 * retries, backoff and the dead-letter queue. This module is only the wire.
 *
 * CONTRACT WITH THE QUEUE: it classifies failures by reading `.status` and
 * `.retryAfterSeconds` off the thrown error (429 -> back off, 403 -> straight
 * to DLQ, no retry). `EmailAPIError` below reproduces that shape exactly, so
 * the existing retry logic keeps working without modification.
 *
 * Env:
 *   RESEND_API_KEY   required
 *   APP_URL          base for the one-click unsubscribe link
 */

import { appUrl } from "./app-url.ts";

export interface SendEmailInput {
  to: string;
  from: string;
  reply_to?: string | null;
  subject: string;
  html?: string | null;
  text?: string | null;
  /** "transactional" | "marketing" — becomes a Resend tag for reporting. */
  purpose?: string | null;
  /** Template name, e.g. "quote-portal-link". Becomes a Resend tag. */
  label?: string | null;
  /** Sent as Idempotency-Key so a retried delivery cannot double-send. */
  idempotency_key?: string | null;
  /** Drives the List-Unsubscribe headers when present. */
  unsubscribe_token?: string | null;
  message_id?: string | null;
}

/** Mirrors the shape process-email-queue already branches on. */
export class EmailAPIError extends Error {
  readonly status: number;
  readonly retryAfterSeconds: number | null;

  constructor(message: string, status: number, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "EmailAPIError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Resend restricts tag values to ASCII letters, numbers, underscores and
 * hyphens. A template name that violates it fails the WHOLE send, so scrub
 * rather than trusting the caller.
 */
function safeTag(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 256);
}

// Moved to ./app-url.ts unchanged. Nine other call sites had the same base URL
// written into them as a legacy literal instead; they now read this one.

/** Seconds to wait after a 429, read from whichever header Resend supplied. */
function retryAfterFrom(headers: Headers): number | null {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const n = Number(retryAfter);
    if (Number.isFinite(n)) return n;
  }
  const reset = headers.get("ratelimit-reset");
  if (reset) {
    const n = Number(reset);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Send one email. Resolves with Resend's message id, or throws EmailAPIError.
 *
 * Deliberately does NOT retry: the queue owns retry policy, and retrying here
 * too would multiply attempts against the rate limit.
 */
export async function sendViaResend(
  input: SendEmailInput,
  opts: { apiKey: string; sendUrl?: string | null },
): Promise<{ id: string }> {
  if (!input.to) throw new EmailAPIError("Recipient address is empty", 400);
  if (!input.html && !input.text) {
    throw new EmailAPIError("Email has neither an HTML nor a text body", 400);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.apiKey}`,
    "Content-Type": "application/json",
  };

  // Resend dedupes on this for 24h, so a queue retry after an ambiguous
  // timeout cannot deliver the same message twice.
  if (input.idempotency_key) headers["Idempotency-Key"] = input.idempotency_key;

  // RFC 8058 one-click unsubscribe. Gmail and Yahoo require this on bulk mail,
  // and it materially helps inbox placement on transactional mail too.
  const mailHeaders: Record<string, string> = {};
  if (input.unsubscribe_token) {
    // The FUNCTIONS host, not the SPA. This pointed at appUrl() -- the Vercel
    // site -- where /functions/v1/* is served by index.html, so every one-click
    // unsubscribe Gmail or Yahoo sent landed on the marketing page and
    // handle-email-unsubscribe was reachable by no link at all.
    const fnHost = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
    const link = `${fnHost}/functions/v1/handle-email-unsubscribe?token=${encodeURIComponent(input.unsubscribe_token)}`;
    mailHeaders["List-Unsubscribe"] = `<${link}>`;
    mailHeaders["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  // Lets a bounce or complaint webhook tie back to our own email_send_log row.
  if (input.message_id) mailHeaders["X-Entity-Ref-ID"] = input.message_id;

  const tags: { name: string; value: string }[] = [];
  if (input.purpose) tags.push({ name: "purpose", value: safeTag(input.purpose) });
  if (input.label) tags.push({ name: "template", value: safeTag(input.label) });

  const body: Record<string, unknown> = {
    from: input.from,
    to: [input.to],
    subject: input.subject,
  };
  if (input.html) body.html = input.html;
  if (input.text) body.text = input.text;
  if (input.reply_to) body.reply_to = input.reply_to;
  if (Object.keys(mailHeaders).length) body.headers = mailHeaders;
  if (tags.length) body.tags = tags;

  const endpoint = opts.sendUrl || "https://api.resend.com/emails";

  let res: Response;
  try {
    res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (err) {
    // Network failure is transient — status 0 so the queue retries rather than
    // treating it as a permanent rejection.
    throw new EmailAPIError(
      `Could not reach the email provider: ${err instanceof Error ? err.message : String(err)}`,
      0,
    );
  }

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const errBody = await res.json();
      detail = errBody?.message || errBody?.error?.message || detail;
    } catch {
      /* non-JSON error body — statusText is all we have */
    }
    throw new EmailAPIError(
      `Resend rejected the send (${res.status}): ${detail}`,
      res.status,
      res.status === 429 ? retryAfterFrom(res.headers) : null,
    );
  }

  const sent = await res.json().catch(() => ({}));
  return { id: String(sent?.id ?? "") };
}
