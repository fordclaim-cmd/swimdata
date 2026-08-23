import { createClient } from 'npm:@supabase/supabase-js@2'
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
  const metadata = {
    provider: 'resend',
    event_type: event.type,
    email_id: event.data?.email_id ?? null,
    bounce: event.data?.bounce ?? null,
  }

  for (const raw of recipients) {
    const email = raw.toLowerCase()

    // Idempotent: Resend retries, and a repeat must not error.
    const { error: suppressError } = await supabase
      .from('suppressed_emails')
      .upsert({ email, reason, metadata }, { onConflict: 'email' })

    if (suppressError) {
      console.error('Failed to upsert suppressed email', {
        error: suppressError,
        email_redacted: redact(email),
      })
      // 500 so Resend retries — losing a suppression means mailing a
      // complainant again, which costs sending reputation.
      return jsonResponse({ error: 'Failed to write suppression' }, 500)
    }

    // Append-only history; never mutate an existing send-log row.
    const { error: insertError } = await supabase.from('email_send_log').insert({
      message_id: event.data?.email_id ?? null,
      template_name: 'system',
      recipient_email: email,
      status: reason === 'bounce' ? 'bounced' : 'complained',
      error_message:
        reason === 'bounce'
          ? `Permanent bounce — ${event.data?.bounce?.message ?? 'address rejected'}`
          : 'Spam complaint — recipient marked email as spam',
      metadata,
    })

    if (insertError) {
      // Non-fatal: the suppression itself is recorded, which is what protects
      // deliverability. Losing the audit line is not worth a retry storm.
      console.warn('Failed to insert email_send_log', { error: insertError })
    }

    console.log('Suppression processed', {
      email_redacted: redact(email),
      reason,
      event_type: event.type,
    })
  }

  return jsonResponse({ success: true, suppressed: recipients.length })
})
