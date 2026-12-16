import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { clientIp, enforceRateLimits, rateLimitedResponse } from '../_shared/rate-limit.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

function jsonResponse(data: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: 'Server configuration error' }, 500)
  }

  // Extract token from query params (GET) or body (POST)
  const url = new URL(req.url)
  let token: string | null = url.searchParams.get('token')

  if (req.method === 'POST') {
    // Detect RFC 8058 one-click unsubscribe: POST with form-encoded body
    // containing "List-Unsubscribe=One-Click". Email clients (Gmail, Apple Mail,
    // etc.) send this when the user clicks "Unsubscribe" in the mail UI.
    const contentType = req.headers.get('content-type') ?? ''
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const formText = await req.text()
      const params = new URLSearchParams(formText)
      // For one-click, token comes from query param (already set above).
      // Otherwise, token may be in the form body.
      if (!params.get('List-Unsubscribe')) {
        const formToken = params.get('token')
        if (formToken) {
          token = formToken
        }
      }
    } else {
      // JSON body (from the app's unsubscribe page)
      try {
        const body = await req.json()
        if (body.token) {
          token = body.token
        }
      } catch {
        // Fall through — token stays from query param
      }
    }
  }

  if (!token) {
    return jsonResponse({ error: 'Token is required' }, 400)
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  const rl = await enforceRateLimits(supabase, [
    { scope: 'handle-email-unsubscribe:ip', identity: clientIp(req), limit: 30, windowSeconds: 60 },
    { scope: 'handle-email-unsubscribe:ip:hour', identity: clientIp(req), limit: 300, windowSeconds: 3600 },
    { scope: 'handle-email-unsubscribe:token', identity: token, limit: 15, windowSeconds: 60 },
  ])
  if (!rl.allowed) {
    console.warn('[handle-email-unsubscribe] rate limited', { rule: rl.rejectedBy })
    return rateLimitedResponse(rl, corsHeaders)
  }

  // Look up the token
  const { data: tokenRecord, error: lookupError } = await supabase
    .from('email_unsubscribe_tokens')
    .select('*')
    .eq('token', token)
    .maybeSingle()

  if (lookupError || !tokenRecord) {
    return jsonResponse({ error: 'Invalid or expired token' }, 404)
  }

  if (tokenRecord.used_at) {
    return jsonResponse({ valid: false, reason: 'already_unsubscribed' })
  }

  // GET: Validate token (the app's unsubscribe page calls this on load)
  if (req.method === 'GET') {
    return jsonResponse({ valid: true })
  }

  // POST: Process the unsubscribe
  //
  // ORDER MATTERS, and it used to be backwards. The token was burned FIRST,
  // then the suppression upsert ran -- and that upsert could never succeed:
  // it sent no company_id, suppressed_emails carries a set_company_id BEFORE
  // INSERT trigger that raises on a null tenant, and its unique key is
  // (company_id, email), not (email), so `onConflict: 'email'` was a 42P10
  // even before the trigger got a say. Every unsubscribe click consumed the
  // token, answered 500, and left the address UN-suppressed; a second click
  // answered "already_unsubscribed". The customer could not get out, and
  // the platform kept mailing an address that had asked it to stop.
  //
  // Now: suppress first, under the token's own tenant and the real unique
  // key. Only once that has landed is the token marked used. A failure
  // leaves the token live so the customer can simply click again.
  const { error: suppressError } = await supabase
    .from('suppressed_emails')
    .upsert(
      {
        company_id: tokenRecord.company_id,
        email: tokenRecord.email.toLowerCase(),
        reason: 'unsubscribe',
      },
      { onConflict: 'company_id,email' },
    )

  if (suppressError) {
    console.error('Failed to suppress email', {
      error: suppressError,
      // The token row names the address; logs need not.
      tokenId: tokenRecord.id,
      companyId: tokenRecord.company_id,
    })
    return jsonResponse({ error: 'Failed to process unsubscribe' }, 500)
  }

  // Atomic check-and-update so two clicks on the same link cannot both claim
  // to have done the work. By this point the address IS suppressed, so a
  // failure here is bookkeeping, not a customer-facing one, and is logged
  // rather than turned into a 500 the customer would act on by clicking again.
  const { data: updated, error: updateError } = await supabase
    .from('email_unsubscribe_tokens')
    .update({ used_at: new Date().toISOString() })
    .eq('token', token)
    .is('used_at', null)
    .select()
    .maybeSingle()

  if (updateError) {
    // Not the token itself: it is a credential that unsubscribes this address.
    console.error('Suppressed, but failed to mark token as used', { error: updateError, tokenId: tokenRecord.id })
  } else if (!updated) {
    return jsonResponse({ success: true, reason: 'already_unsubscribed' })
  }

  console.log('Email unsubscribed', { tokenId: tokenRecord.id, companyId: tokenRecord.company_id })

  return jsonResponse({ success: true })
})
