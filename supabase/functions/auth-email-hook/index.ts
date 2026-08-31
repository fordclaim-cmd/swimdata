import * as React from 'npm:react@18.3.1'
import { renderAsync } from 'npm:@react-email/components@0.0.22'
import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { verifyStandardWebhook, WebhookVerificationError } from '../_shared/standard-webhooks.ts'
import { SignupEmail } from '../_shared/email-templates/signup.tsx'
import { InviteEmail } from '../_shared/email-templates/invite.tsx'
import { MagicLinkEmail } from '../_shared/email-templates/magic-link.tsx'
import { RecoveryEmail } from '../_shared/email-templates/recovery.tsx'
import { EmailChangeEmail } from '../_shared/email-templates/email-change.tsx'
import { ReauthenticationEmail } from '../_shared/email-templates/reauthentication.tsx'

/**
 * Supabase Auth "Send Email" hook — confirmations, password resets, invites,
 * magic links, email changes, reauthentication codes.
 *
 * REWRITTEN to be a NATIVE Supabase Auth hook. It previously authenticated with
 * `npm:@lovable.dev/webhooks-js` against a LOVABLE_API_KEY and parsed a
 * Lovable-shaped payload, which meant password resets for this product depended
 * on a platform this project has no relationship with. Nothing here reaches
 * that platform now.
 *
 * Two consequences of the rewrite, both deliberate:
 *   - The signature is verified with the Standard Webhooks scheme Supabase Auth
 *     actually uses (see ../_shared/standard-webhooks.ts).
 *   - The payload is Supabase's own shape: `{ user, email_data }`, where the
 *     action lives at `email_data.email_action_type` — NOT the previous
 *     `data.action_type`. Reading the old path would silently render the wrong
 *     template for every message.
 *
 * Sending is unchanged: this enqueues into our own pgmq `auth_emails` queue and
 * `process-email-queue` delivers it via Resend.
 *
 * Env:
 *   SEND_EMAIL_HOOK_SECRET   from Supabase → Authentication → Hooks ("v1,whsec_…")
 *   APP_URL                  public site URL, for links and the From identity
 *   EMAIL_FROM_NAME          display name on the From address
 *   EMAIL_FROM_DOMAIN        verified Resend domain
 *   EMAIL_PREVIEW_SECRET     optional; enables the /preview route when set
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, webhook-id, webhook-timestamp, webhook-signature',
}

const EMAIL_SUBJECTS: Record<string, string> = {
  signup: 'Confirm your email',
  invite: "You've been invited",
  magiclink: 'Your login link',
  recovery: 'Reset your password',
  email_change: 'Confirm your new email',
  reauthentication: 'Your verification code',
}

const EMAIL_TEMPLATES: Record<string, React.ComponentType<any>> = {
  signup: SignupEmail,
  invite: InviteEmail,
  magiclink: MagicLinkEmail,
  recovery: RecoveryEmail,
  email_change: EmailChangeEmail,
  reauthentication: ReauthenticationEmail,
}

// Platform identity. Previously hardcoded to another company's domain, which
// put their branding on every tenant's auth mail. EMAIL_FROM_DOMAIN must be a
// domain verified in Resend or every send is rejected.
const SITE_NAME = Deno.env.get('EMAIL_FROM_NAME') || 'OnePolerApp'
const FROM_DOMAIN = Deno.env.get('EMAIL_FROM_DOMAIN') || 'notify.onepolerapp.com'
const APP_URL = (Deno.env.get('APP_URL') || 'https://www.onepolerapp.com').replace(/\/+$/, '')

const SAMPLE_EMAIL = 'user@example.test'
const SAMPLE_DATA: Record<string, object> = {
  signup: { siteName: SITE_NAME, siteUrl: APP_URL, recipient: SAMPLE_EMAIL, confirmationUrl: APP_URL },
  magiclink: { siteName: SITE_NAME, confirmationUrl: APP_URL },
  recovery: { siteName: SITE_NAME, confirmationUrl: APP_URL },
  invite: { siteName: SITE_NAME, siteUrl: APP_URL, confirmationUrl: APP_URL },
  email_change: { siteName: SITE_NAME, email: SAMPLE_EMAIL, newEmail: SAMPLE_EMAIL, confirmationUrl: APP_URL },
  reauthentication: { token: '123456' },
}

/** Supabase Auth surfaces `error.message` to the end user; plain 500s show nothing. */
function hookError(message: string, httpCode = 500): Response {
  return new Response(
    JSON.stringify({ error: { http_code: httpCode, message } }),
    { status: httpCode, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
  )
}

/** Renders a template to HTML without sending. Off unless EMAIL_PREVIEW_SECRET is set. */
async function handlePreview(req: Request): Promise<Response> {
  const previewCorsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type',
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: previewCorsHeaders })
  }

  // Was gated on LOVABLE_API_KEY. Now its own secret, and absent that secret the
  // route does not exist — a preview endpoint that renders arbitrary templates
  // should be off by default, not open by default.
  const previewSecret = Deno.env.get('EMAIL_PREVIEW_SECRET')
  const authHeader = req.headers.get('Authorization')
  if (!previewSecret || authHeader !== `Bearer ${previewSecret}`) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { ...previewCorsHeaders, 'Content-Type': 'application/json' },
    })
  }

  let type: string
  try {
    type = (await req.json()).type
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON in request body' }), {
      status: 400,
      headers: { ...previewCorsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const EmailTemplate = EMAIL_TEMPLATES[type]
  if (!EmailTemplate) {
    return new Response(JSON.stringify({ error: `Unknown email type: ${type}` }), {
      status: 400,
      headers: { ...previewCorsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const html = await renderAsync(React.createElement(EmailTemplate, SAMPLE_DATA[type] || {}))
  return new Response(html, {
    status: 200,
    headers: { ...previewCorsHeaders, 'Content-Type': 'text/html; charset=utf-8' },
  })
}

async function handleWebhook(req: Request): Promise<Response> {
  const secret = Deno.env.get('SEND_EMAIL_HOOK_SECRET')
  if (!secret) {
    console.error('SEND_EMAIL_HOOK_SECRET not configured')
    return hookError('Email hook is not configured', 500)
  }

  // Verify against the RAW body: the signature covers the exact bytes, so
  // re-serialising parsed JSON would change key order and break it.
  const rawBody = await req.text()
  try {
    await verifyStandardWebhook({ body: rawBody, headers: req.headers, secret })
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      console.error('Auth hook signature rejected', { code: error.code })
      return hookError('Invalid signature', 401)
    }
    console.error('Auth hook verification failed', { error })
    return hookError('Invalid webhook', 400)
  }

  let payload: {
    user?: { email?: string; new_email?: string }
    email_data?: {
      token?: string
      token_hash?: string
      redirect_to?: string
      email_action_type?: string
      site_url?: string
    }
  }
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return hookError('Invalid JSON payload', 400)
  }

  const emailData = payload.email_data ?? {}
  const emailType = emailData.email_action_type ?? ''
  const recipient = payload.user?.email ?? ''

  if (!recipient) {
    console.error('Auth hook payload has no user email', { emailType })
    return hookError('Payload is missing the recipient', 400)
  }

  const EmailTemplate = EMAIL_TEMPLATES[emailType]
  if (!EmailTemplate) {
    console.error('Unknown auth email type', { emailType })
    return hookError(`Unknown email type: ${emailType}`, 400)
  }

  // Build a direct link using token_hash rather than Supabase's one-time
  // /verify URL. Mail scanners (Gmail, Outlook) pre-fetch links and would
  // silently consume a single-use verify token before the recipient clicks.
  const tokenHash = emailData.token_hash
  const redirectTo = emailData.redirect_to
  const appBase = (redirectTo && redirectTo.replace(/\?.*$/, '').replace(/\/$/, '')) || APP_URL

  const directUrl = tokenHash
    ? (() => {
        const path =
          emailType === 'recovery' ? '/reset-password'
          : emailType === 'invite' ? '/accept-invite'
          : '/'
        const base = redirectTo && /\/(reset-password|accept-invite)/.test(redirectTo)
          ? redirectTo.replace(/\?.*$/, '')
          : `${appBase.replace(/\/+$/, '')}${path}`
        const next = redirectTo ? `&next=${encodeURIComponent(redirectTo)}` : ''
        return `${base}?token_hash=${encodeURIComponent(tokenHash)}&type=${encodeURIComponent(emailType)}${next}`
      })()
    : `${APP_URL}/auth`

  const templateProps = {
    siteName: SITE_NAME,
    siteUrl: APP_URL,
    recipient,
    confirmationUrl: directUrl,
    token: emailData.token,
    email: recipient,
    newEmail: payload.user?.new_email,
  }

  const html = await renderAsync(React.createElement(EmailTemplate, templateProps))
  const text = await renderAsync(React.createElement(EmailTemplate, templateProps), {
    plainText: true,
  })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const messageId = crypto.randomUUID()

  // Log pending BEFORE enqueue so a crash still leaves a trace.
  await supabase.from('email_send_log').insert({
    message_id: messageId,
    template_name: emailType,
    recipient_email: recipient,
    status: 'pending',
  })

  const { error: enqueueError } = await supabase.rpc('enqueue_email', {
    queue_name: 'auth_emails',
    payload: {
      message_id: messageId,
      to: recipient,
      from: `${SITE_NAME} <noreply@${FROM_DOMAIN}>`,
      subject: EMAIL_SUBJECTS[emailType] || 'Notification',
      html,
      text,
      purpose: 'transactional',
      label: emailType,
      idempotency_key: messageId,
      queued_at: new Date().toISOString(),
    },
  })

  if (enqueueError) {
    console.error('Failed to enqueue auth email', { error: enqueueError, emailType })
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      template_name: emailType,
      recipient_email: recipient,
      status: 'failed',
      error_message: 'Failed to enqueue email',
    })
    return hookError('Could not queue the email', 500)
  }

  console.log('Auth email enqueued', { emailType, recipient })

  // Supabase Auth treats an empty object as success.
  return new Response('{}', {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  const url = new URL(req.url)

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  if (url.pathname.endsWith('/preview')) {
    return handlePreview(req)
  }

  try {
    return await handleWebhook(req)
  } catch (error) {
    console.error('Auth hook handler error:', error)
    return hookError(error instanceof Error ? error.message : 'Unknown error', 500)
  }
})
