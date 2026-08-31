import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { verifyStandardWebhook, WebhookVerificationError } from '../_shared/standard-webhooks.ts'

/**
 * Resend delivery-event webhook — records hard bounces and spam complaints so
 * we stop mailing addresses that reject us.
 *
 * REWRITTEN off `npm:@lovable.dev/webhooks-js`, which authenticated with a
 * LOVABLE_API_KEY against events relayed by that platform's Go API. This
 * project has no relationship with it; events now come straight from Resend,
 * signed with Svix (the Standard Webhooks scheme) and verified locally.
 *
 * ONE BEHAVIOURAL FIX WORTH KNOWING: the old handler suppressed on any event it
 * was handed. Resend distinguishes Permanent from Transient bounces, and a
 * transient bounce is a full mailbox or a greylisting — temporary. Permanently
 * suppressing a paying customer's address because their inbox was full for an
 * afternoon is a silent, hard-to-diagnose way to lose their mail forever, so
 * only Permanent bounces and complaints suppress here.
 *
 * Env:
 *   RESEND_WEBHOOK_SECRET   signing secret from the Resend dashboard ("whsec_…")
 */

type Reason = 'bounce' | 'complaint'

interface ResendEvent {
  type?: string
  data?: {
    email_id?: string
    to?: string[] | string
    bounce?: { type?: string; subType?: string; message?: string }
  }
}

function jsonResponse(data: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Never log a full address; enough to correlate, not enough to leak a list. */
function redact(email: string): string {
  const [local, domain] = email.split('@')
  return `${(local ?? '?')[0] ?? '?'}***@${domain ?? '?'}`
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }

  const secret = Deno.env.get('RESEND_WEBHOOK_SECRET')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!secret || !supabaseUrl || !supabaseServiceKey) {
    console.error('Missing required environment variables', {
      RESEND_WEBHOOK_SECRET: !!secret,
      SUPABASE_URL: !!supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: !!supabaseServiceKey,
    })
    return jsonResponse({ error: 'Server configuration error' }, 500)
  }

  // Signature covers the raw bytes, so verify before parsing.
  const rawBody = await req.text()
  try {
    await verifyStandardWebhook({ body: rawBody, headers: req.headers, secret })
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      console.error('Resend webhook rejected', { code: error.code })
      const status = error.code === 'missing_headers' ? 400 : 401
      return jsonResponse({ error: 'Invalid signature' }, status)
    }
    console.error('Unexpected error during verification', { error })
    return jsonResponse({ error: 'Internal error' }, 500)
  }

  let event: ResendEvent
  try {
    event = JSON.parse(rawBody)
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400)
  }

  // Decide whether this event should suppress anything at all.
  let reason: Reason | null = null
  if (event.type === 'email.complained') {
    reason = 'complaint'
  } else if (event.type === 'email.bounced') {
    const bounceType = (event.data?.bounce?.type ?? '').toLowerCase()
    // Undetermined is treated as transient: when Resend cannot tell, the safe
    // default is to keep mailing rather than to silently blacklist.
    if (bounceType === 'permanent') reason = 'bounce'
  }

  if (!reason) {
    // 200, not an error: delivered/opened/clicked and transient bounces are
    // normal traffic. A non-2xx would make Resend retry them forever.
    console.log('Resend event ignored', {
      type: event.type,
      bounce_type: event.data?.bounce?.type,
    })
    return jsonResponse({ success: true, ignored: true })
  }

  const recipients = (
    Array.isArray(event.data?.to) ? event.data!.to : [event.data?.to]
  ).filter((r): r is string => typeof r === 'string' && r.includes('@'))

  if (!recipients.length) {
    console.error('Suppression event carried no usable recipient', { type: event.type })
    return jsonResponse({ error: 'No recipient in payload' }, 400)
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  // WHERE THE PROVIDER DETAIL GOES.
  //
  // This used to pass `metadata: {…}` to BOTH writes. Neither table has a
  // `metadata` column, so PostgREST answered 400 PGRST204 ("Could not find the
  // 'metadata' column of 'suppressed_emails' in the schema cache") on the
  // upsert — and the upsert is the one whose failure returns 500, so every
  // bounce and every complaint Resend has ever delivered here was rejected and
  // retried forever. Nothing was suppressed and nothing was logged.
  //
  // `suppressed_emails` is (email, reason, created_at, company_id) and nothing
  // more; `email_send_log` has a free-text `error_message`. So the provider
  // trail is folded into `error_message` on the append-only log row written
  // alongside every suppression — same information, same request, one column
  // that exists — rather than dropped. (The alternative is a migration adding
  // `metadata jsonb` to both tables; see the note in the handover.)
  const detail = [
    'provider=resend',
    `event=${event.type ?? 'unknown'}`,
    `email_id=${event.data?.email_id ?? 'none'}`,
    event.data?.bounce?.type ? `bounce_type=${event.data.bounce.type}` : null,
    event.data?.bounce?.subType ? `bounce_subtype=${event.data.bounce.subType}` : null,
  ]
    .filter(Boolean)
    .join(' ')

  /**
   * WHICH TENANT.
   *
   * `suppressed_emails.company_id` is NOT NULL and defaults to
   * auth_company_id(). This is a webhook: there is no user JWT, so that default
   * is NULL and a trigger raises 22004 "company_id is required: no tenant
   * session present and none supplied". A Resend event carries no tenant
   * either, so it has to be recovered from our own send history:
   *
   *   1. the send-log row for this exact Resend message id — authoritative;
   *   2. failing that, every tenant that has ever mailed this address. A hard
   *      bounce is a property of the mailbox, not of the sender, so suppressing
   *      it for each of them is correct rather than over-broad.
   *
   * Returns null (not an empty list) when the lookup itself failed, so the
   * caller can tell "nobody mailed them" apart from "we could not find out" —
   * an empty read treated as the former is how a suppression goes missing.
   */
  async function tenantsFor(email: string): Promise<string[] | null> {
    const emailId = event.data?.email_id
    if (emailId) {
      const { data, error } = await supabase
        .from('email_send_log')
        .select('company_id')
        .eq('message_id', emailId)
        .not('company_id', 'is', null)
      if (error) {
        console.error('send-log lookup by message_id failed', { error })
        return null
      }
      const ids = [...new Set((data ?? []).map((r) => r.company_id as string))]
      if (ids.length) return ids
    }

    const { data, error } = await supabase
      .from('email_send_log')
      .select('company_id')
      .eq('recipient_email', email)
      .not('company_id', 'is', null)
    if (error) {
      console.error('send-log lookup by recipient failed', { error })
      return null
    }
    return [...new Set((data ?? []).map((r) => r.company_id as string))]
  }

  let suppressed = 0
  const unattributed: string[] = []

  for (const raw of recipients) {
    const email = raw.toLowerCase()

    const companyIds = await tenantsFor(email)
    if (companyIds === null) {
      // The lookup failed, not the write. 500 so Resend retries.
      return jsonResponse({ error: 'Failed to resolve tenant for suppression' }, 500)
    }
    if (!companyIds.length) {
      // We have no record of mailing this address, so there is no tenant to
      // suppress it for. Retrying cannot change that — report it loudly in
      // both the log and the response instead of pretending it succeeded.
      console.error('Suppression could not be attributed to any tenant', {
        email_redacted: redact(email),
        reason,
        event_type: event.type,
      })
      unattributed.push(redact(email))
      continue
    }

    for (const company_id of companyIds) {
      // Idempotent: Resend retries, and a repeat must not error. The unique
      // index is (company_id, email) -- `onConflict: 'email'` alone matched no
      // constraint and would have failed 42P10 even with the column fixed.
      const { error: suppressError } = await supabase
        .from('suppressed_emails')
        .upsert({ company_id, email, reason }, { onConflict: 'company_id,email' })

      if (suppressError) {
        console.error('Failed to upsert suppressed email', {
          error: suppressError,
          email_redacted: redact(email),
          company_id,
        })
        // 500 so Resend retries — losing a suppression means mailing a
        // complainant again, which costs sending reputation.
        return jsonResponse({ error: 'Failed to write suppression' }, 500)
      }
      suppressed++

      // Append-only history; never mutate an existing send-log row.
      const { error: insertError } = await supabase.from('email_send_log').insert({
        company_id,
        message_id: event.data?.email_id ?? null,
        template_name: 'system',
        recipient_email: email,
        status: reason === 'bounce' ? 'bounced' : 'complained',
        error_message:
          (reason === 'bounce'
            ? `Permanent bounce — ${event.data?.bounce?.message ?? 'address rejected'}`
            : 'Spam complaint — recipient marked email as spam') + ` [${detail}]`,
      })

      if (insertError) {
        // Non-fatal: the suppression itself is recorded, which is what protects
        // deliverability. Losing the audit line is not worth a retry storm.
        console.warn('Failed to insert email_send_log', { error: insertError, company_id })
      }

      console.log('Suppression processed', {
        email_redacted: redact(email),
        reason,
        event_type: event.type,
        company_id,
      })
    }
  }

  return jsonResponse({ success: true, suppressed, unattributed })
})
