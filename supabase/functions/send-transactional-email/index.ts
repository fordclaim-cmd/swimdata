import * as React from 'npm:react@18.3.1'
import { renderAsync } from 'npm:@react-email/components@0.0.22'
import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { TEMPLATES } from '../_shared/transactional-email-templates/registry.ts'

// Platform sending identity.
//
// These were hardcoded to "floridasbestpools" / notify.floridasbestpools.com
// by the scaffold this app was copied from. In a product sold to OTHER pool
// companies that is a real defect, not cosmetics: every tenant's customer mail
// went out branded as a different company, and every reply routed to that
// company's inbox -- other operators' customers replying into a stranger's
// mailbox. Now env-driven, defaulting to the platform's own domain.
//
// EMAIL_FROM_DOMAIN must be a domain verified in Resend, or every send 403s.
const SITE_NAME = Deno.env.get('EMAIL_FROM_NAME') || 'OnePolerApp'
const FROM_DOMAIN = Deno.env.get('EMAIL_FROM_DOMAIN') || 'notify.onepolerapp.com'
// Address that receives customer replies to transactional emails.
//
// STILL PLATFORM-WIDE, NOT PER-TENANT. Making replies reach the pool company
// that actually sent the mail needs company_id threaded through this function
// and every caller of it; none of them pass one today. Until then this is a
// platform inbox, which is at least correct rather than someone else's.
const REPLY_TO_EMAIL =
  Deno.env.get('REPLY_TO_EMAIL') || `support@${FROM_DOMAIN}`

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

// Generate a cryptographically random 32-byte hex token
function generateToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

// Auth: verify_jwt at the gateway only proves the caller holds a key that is
// PUBLIC by design (the anon/publishable key ships inside the browser bundle).
// This function can email anyone from our verified domain with arbitrary
// template content, so it additionally requires a shared secret held only by
// trusted server-side callers. Set it once via:
//   supabase secrets set TRANSACTIONAL_EMAIL_SECRET=<random-32-byte-hex>
const EMAIL_SHARED_SECRET = Deno.env.get('TRANSACTIONAL_EMAIL_SECRET')

// The project's own service-role/secret key, compared BY VALUE.
//
// The role-claim check below reads `role` out of a decoded JWT. That works for
// a LEGACY service-role key and for nothing else. This project's key is the new
// `sb_secret_...` format, which is not a JWT at all, so `tokenRole` came back
// empty for every server-side caller — and with TRANSACTIONAL_EMAIL_SECRET
// unset, the gate 401'd all of them. That is not a hypothetical: as of
// 2026-08-31 `email_send_log` contains no row for ANY registry template. Every
// caller of this function — stripe-webhook's payment receipt and internal
// notification, send-visit-report, autopay-link — has been failing silently
// since the gate was added. The only mail this platform has ever sent is
// auth-email-hook's signup mail, which enqueues directly and never comes here.
//
// Comparing the presented bearer against the service-role key itself is exactly
// as strong as the shared secret and covers both key formats: holding this
// value already grants full database access, so it cannot be a privilege
// escalation. The anon/publishable key is a DIFFERENT value and still fails.
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

/** Length-independent equality. Never short-circuits on the first differing byte. */
function constantTimeEquals(provided: string, expected: string): boolean {
  const a = new TextEncoder().encode(provided)
  const b = new TextEncoder().encode(expected)
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i] ^ b[i]
  return diff === 0
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  // Shared-secret gate (defense in depth on top of verify_jwt). Allowed:
  //   1. A caller holding TRANSACTIONAL_EMAIL_SECRET (header x-email-secret), or
  //   2. A caller presenting the project's service-role key — either as a
  //      legacy JWT carrying role=service_role, or by value for the new
  //      `sb_secret_...` format, which is not a JWT and has no claims to read.
  // The anon/publishable key satisfies NEITHER: it ships in the browser bundle
  // and proves nothing. Every compare is constant-time so timing cannot leak a
  // secret byte-by-byte.
  const authHeader = req.headers.get('Authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  let tokenRole = ''
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    tokenRole = typeof payload?.role === 'string' ? payload.role : ''
  } catch { /* not a JWT — the sb_secret_ path below covers that case */ }

  const secretOk = Boolean(EMAIL_SHARED_SECRET) &&
    constantTimeEquals(req.headers.get('x-email-secret') ?? '', EMAIL_SHARED_SECRET as string)

  const serviceKeyOk = Boolean(SERVICE_ROLE_KEY) && Boolean(token) &&
    constantTimeEquals(token, SERVICE_ROLE_KEY as string)

  if (!secretOk && !serviceKeyOk && tokenRole !== 'service_role') {
    if (!EMAIL_SHARED_SECRET) {
      console.error('Caller presented neither TRANSACTIONAL_EMAIL_SECRET nor the service-role key')
    }
    return new Response(
      JSON.stringify({ error: 'Unauthorized' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !supabaseServiceKey) {
    console.error('Missing required environment variables')
    return new Response(
      JSON.stringify({ error: 'Server configuration error' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // Parse request body
  let templateName: string
  let recipientEmail: string
  let idempotencyKey: string
  let messageId: string
  let companyId: string | null = null
  let templateData: Record<string, any> = {}
  try {
    const body = await req.json()
    templateName = body.templateName || body.template_name
    recipientEmail = body.recipientEmail || body.recipient_email
    messageId = crypto.randomUUID()
    idempotencyKey = body.idempotencyKey || body.idempotency_key || messageId
    // Tenant the mail belongs to. Needed for the unsubscribe-token write: the
    // BEFORE INSERT trigger `set_company_id` on email_unsubscribe_tokens
    // rejects a row with 22004 when there is no tenant session AND no explicit
    // company_id -- and this function always runs as the service role, where
    // auth_company_id() is NULL. Callers that do not pass it cannot mint a
    // token and are refused up front (see the guard below) rather than failing
    // three steps later, and only on the sends that happen to need a new token.
    //
    // Trusting the body is correct HERE and only here: reaching this function
    // already requires the service-role key or the shared secret, so the caller
    // is a trusted server, not a browser. NO BROWSER EVER CALLS THIS FUNCTION
    // DIRECTLY, and none may start: a browser holds only the publishable key,
    // which fails the gate above, and a browser's claim about its own tenant is
    // not evidence. Server callers resolve the value themselves --
    // requireTenant() off `profiles` for user-initiated sends, the Stripe
    // connected-account lookup for webhook sends.
    const rawCompany = body.companyId || body.company_id
    companyId = typeof rawCompany === 'string' && rawCompany ? rawCompany : null
    if (body.templateData && typeof body.templateData === 'object') {
      templateData = body.templateData
    }
  } catch {
    return new Response(
      JSON.stringify({ error: 'Invalid JSON in request body' }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  if (!templateName) {
    return new Response(
      JSON.stringify({ error: 'templateName is required' }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 1. Look up template from registry (early — needed to resolve recipient)
  const template = TEMPLATES[templateName]

  if (!template) {
    console.error('Template not found in registry', { templateName })
    return new Response(
      JSON.stringify({
        error: `Template '${templateName}' not found. Available: ${Object.keys(TEMPLATES).join(', ')}`,
      }),
      {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // Resolve effective recipient: template-level `to` takes precedence over
  // the caller-provided recipientEmail. This allows notification templates
  // to always send to a fixed address (e.g., site owner from env var).
  const effectiveRecipient = template.to || recipientEmail

  if (!effectiveRecipient) {
    return new Response(
      JSON.stringify({
        error: 'recipientEmail is required (unless the template defines a fixed recipient)',
      }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // Create Supabase client with service role (bypasses RLS)
  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  // ── POLICY: a send with no tenant is refused, BEFORE anything is attempted ──
  //
  // WHAT THIS ENFORCES. Every caller must name the company the mail belongs to.
  // The only thing that structurally needs it today is the unsubscribe-token
  // write further down (`set_company_id` raises 22004 for a service-role insert
  // that supplies no tenant), but the requirement is stated here, once, instead
  // of being an emergent property of one INSERT.
  //
  // WHY UP FRONT RATHER THAN AT THE TOKEN WRITE. The token is keyed by email
  // address and reused, so a companyId-less caller previously failed only on the
  // FIRST send to a given recipient and succeeded on every send after it. That
  // is the worst possible shape for a bug: it passes in testing, fails for new
  // customers, and the two look identical from outside. Deterministic beats
  // lucky. A caller that reaches this line without a tenant has a programming
  // error, and 500 is the honest status for one.
  //
  // ── OPEN QUESTION FOR THE OWNER — DELIBERATELY NOT DECIDED HERE ──
  //
  // Should an unsubscribe token be able to BLOCK a transactional send at all?
  //
  // Everything in TEMPLATES is transactional or relationship mail: an invoice,
  // a payment receipt, a quote the customer asked for, a visit report, an
  // internal alert. CAN-SPAM (16 CFR 316 / 15 U.S.C. 7702(2)) treats those
  // differently from commercial mail: a message whose primary purpose is to
  // facilitate a transaction the recipient already agreed to is exempt from the
  // opt-out mechanism requirement. It is not required to carry an unsubscribe
  // link, and it is not required to honour one. Marketing mail is.
  //
  // So the current design makes a legally optional footer into a hard
  // dependency of a business-critical send. An invoice that does not go out is
  // a business failure; a receipt that does not go out is a support ticket.
  //
  // RECOMMENDATION (needs the owner's sign-off before anyone implements it):
  // mark each registry template `category: 'transactional' | 'marketing'`, and
  // for transactional templates render the email with NO unsubscribe footer and
  // skip the token mint entirely, so no token failure can ever hold back an
  // invoice. Marketing templates keep today's behaviour: token required,
  // suppression list honoured, send blocked if the token cannot be minted. The
  // suppression check above stays unconditional either way — a hard bounce or a
  // spam complaint must still stop mail to that address, transactional or not.
  //
  // Until that decision is made the behaviour is: NO TENANT, NO SEND, for every
  // template. Do not soften this by defaulting companyId to some platform
  // company; that would silently file one tenant's customer under another.
  if (!companyId) {
    console.error('Refusing to send: caller supplied no companyId', {
      templateName,
      effectiveRecipient,
    })
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      company_id: companyId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'failed',
      error_message: 'companyId is required: the caller named no tenant for this email',
    })
    return new Response(
      JSON.stringify({
        error: 'Failed to prepare email',
        code: 'company_id_required',
      }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 2. Check suppression list (fail-closed: if we can't verify, don't send)
  const { data: suppressed, error: suppressionError } = await supabase
    .from('suppressed_emails')
    .select('id')
    .eq('email', effectiveRecipient.toLowerCase())
    .maybeSingle()

  if (suppressionError) {
    console.error('Suppression check failed — refusing to send', {
      error: suppressionError,
      effectiveRecipient,
    })
    return new Response(
      JSON.stringify({ error: 'Failed to verify suppression status' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  if (suppressed) {
    // Log the suppressed attempt
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      company_id: companyId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'suppressed',
    })

    console.log('Email suppressed', { effectiveRecipient, templateName })
    return new Response(
      JSON.stringify({ success: false, reason: 'email_suppressed' }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 3. Get or create unsubscribe token (one token per email address)
  //
  // KNOWN CONSEQUENCE OF THE SCHEMA, recorded so the next reader does not think
  // the tenant threading below is broken: email_unsubscribe_tokens carries
  // `UNIQUE (email)` PLATFORM-WIDE, not `UNIQUE (company_id, email)`. So the
  // FIRST company to email a given address owns that token row forever, and a
  // second company's mail to the same person reuses it — footer link and all —
  // while `company_id` still names company A. On a platform where one homeowner
  // can be the customer of two pool companies, that means one unsubscribe
  // click can silently be attributed to the wrong tenant.
  //
  // `companyId` below is therefore the tenant of the SEND, and is only ever
  // written when the row is created. This is on the same decision as the
  // CAN-SPAM note above: if transactional templates stop minting tokens
  // entirely, the collision surface shrinks to marketing mail, where per-tenant
  // scoping (`UNIQUE (company_id, email)`) is what it should have been.
  const normalizedEmail = effectiveRecipient.toLowerCase()
  let unsubscribeToken: string

  // Check for existing token for this email
  const { data: existingToken, error: tokenLookupError } = await supabase
    .from('email_unsubscribe_tokens')
    .select('token, used_at')
    .eq('email', normalizedEmail)
    .maybeSingle()

  if (tokenLookupError) {
    console.error('Token lookup failed', {
      error: tokenLookupError,
      email: normalizedEmail,
    })
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      company_id: companyId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'failed',
      error_message: 'Failed to look up unsubscribe token',
    })
    return new Response(
      JSON.stringify({ error: 'Failed to prepare email' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  if (existingToken && !existingToken.used_at) {
    // Reuse existing unused token
    unsubscribeToken = existingToken.token
  } else if (!existingToken) {
    // Create new token — upsert handles concurrent inserts gracefully
    unsubscribeToken = generateToken()
    // company_id is REQUIRED here: the set_company_id trigger raises 22004 for
    // a service-role insert that supplies none, and this client is always the
    // service role. It is non-null by the time control reaches this line — the
    // policy guard above returns 500 otherwise — so this is a plain write, not
    // a second copy of the check.
    const { error: tokenError } = await supabase
      .from('email_unsubscribe_tokens')
      .upsert(
        { token: unsubscribeToken, email: normalizedEmail, company_id: companyId },
        { onConflict: 'email', ignoreDuplicates: true }
      )

    if (tokenError) {
      console.error('Failed to create unsubscribe token', {
        error: tokenError,
      })
      await supabase.from('email_send_log').insert({
        message_id: messageId,
        company_id: companyId,
        template_name: templateName,
        recipient_email: effectiveRecipient,
        status: 'failed',
        error_message: 'Failed to create unsubscribe token',
      })
      return new Response(
        JSON.stringify({ error: 'Failed to prepare email' }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      )
    }

    // If another request raced us, our upsert was silently ignored.
    // Re-read to get the actual stored token.
    const { data: storedToken, error: reReadError } = await supabase
      .from('email_unsubscribe_tokens')
      .select('token')
      .eq('email', normalizedEmail)
      .maybeSingle()

    if (reReadError || !storedToken) {
      console.error('Failed to read back unsubscribe token after upsert', {
        error: reReadError,
        email: normalizedEmail,
      })
      await supabase.from('email_send_log').insert({
        message_id: messageId,
        company_id: companyId,
        template_name: templateName,
        recipient_email: effectiveRecipient,
        status: 'failed',
        error_message: 'Failed to confirm unsubscribe token storage',
      })
      return new Response(
        JSON.stringify({ error: 'Failed to prepare email' }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      )
    }
    unsubscribeToken = storedToken.token
  } else {
    // Token exists but is already used — email should have been caught by suppression check above.
    // This is a safety fallback; log and skip sending.
    console.warn('Unsubscribe token already used but email not suppressed', {
      email: normalizedEmail,
    })
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      company_id: companyId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'suppressed',
      error_message:
        'Unsubscribe token used but email missing from suppressed list',
    })
    return new Response(
      JSON.stringify({ success: false, reason: 'email_suppressed' }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 4. Render React Email template to HTML and plain text
  const html = await renderAsync(
    React.createElement(template.component, templateData)
  )
  const plainText = await renderAsync(
    React.createElement(template.component, templateData),
    { plainText: true }
  )

  // Resolve subject — supports static string or dynamic function
  const resolvedSubject =
    typeof template.subject === 'function'
      ? template.subject(templateData)
      : template.subject

  // 5. Enqueue the pre-rendered email for async processing by the dispatcher.
  // The dispatcher (process-email-queue) handles sending, retries, and rate-limit backoff.

  // Log pending BEFORE enqueue so we have a record even if enqueue crashes
  await supabase.from('email_send_log').insert({
    message_id: messageId,
    company_id: companyId,
    template_name: templateName,
    recipient_email: effectiveRecipient,
    status: 'pending',
  })

  const { error: enqueueError } = await supabase.rpc('enqueue_email', {
    queue_name: 'transactional_emails',
    payload: {
      message_id: messageId,
      to: effectiveRecipient,
      from: `${SITE_NAME} <noreply@${FROM_DOMAIN}>`,
      reply_to: REPLY_TO_EMAIL,
      subject: resolvedSubject,
      html,
      text: plainText,
      purpose: 'transactional',
      label: templateName,
      idempotency_key: idempotencyKey,
      unsubscribe_token: unsubscribeToken,
      queued_at: new Date().toISOString(),
    },
  })

  if (enqueueError) {
    console.error('Failed to enqueue email', {
      error: enqueueError,
      templateName,
      effectiveRecipient,
    })

    await supabase.from('email_send_log').insert({
      message_id: messageId,
      company_id: companyId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'failed',
      error_message: 'Failed to enqueue email',
    })

    return new Response(JSON.stringify({ error: 'Failed to enqueue email' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  console.log('Transactional email enqueued', { templateName, effectiveRecipient })

  return new Response(
    JSON.stringify({ success: true, queued: true }),
    {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    }
  )
})
