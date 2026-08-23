import { isServiceRoleCaller } from '../_shared/service-role.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

/**
 * Runs on a schedule (6 PM local). When auto-send is enabled in
 * customer_report_settings, every pending draft visit report with a valid
 * recipient email is sent to the customer and the draft is cleared.
 * When auto-send is off, nothing is sent — drafts wait for manual approval.
 *
 * AUTH: requires the CRON_SECRET header (scheduled runs) or an authenticated
 * admin/manager user. This function mass-emails customers from our domain;
 * anonymous triggering would enable mail-bombing and deliverability damage.
 */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  const n = Math.min(ea.length, eb.length)
  for (let i = 0; i < n; i++) diff |= ea[i]! ^ eb[i]!
  return diff === 0
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(supabaseUrl, serviceKey)

  const cronSecret = Deno.env.get('CRON_SECRET') ?? ''
  const authHeader = req.headers.get('Authorization') ?? ''

  let authorized = false
  // The scheduler sends the service-role key as a Bearer token and no
  // x-cron-secret header. CRON_SECRET is not configured, so the first branch
  // never matched and the second handed a service-role JWT to getUser(), which
  // cannot resolve a user -- every hourly run 401'd, invisibly (pg_net is async,
  // so cron.job_run_details still said "succeeded").
  if (isServiceRoleCaller(authHeader, serviceKey)) {
    authorized = true
  } else if (cronSecret && safeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)) {
    authorized = true
  } else if (authHeader.startsWith('Bearer ')) {
    const jwt = authHeader.slice(7).trim()
    const anon = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY') ?? '')
    const { data: userData, error: userErr } = await anon.auth.getUser(jwt)
    if (!userErr && userData.user) {
      const { data: roles } = await admin
        .from('user_roles')
        .select('role')
        .eq('user_id', userData.user.id)
      authorized = (roles || []).some((r: any) =>
        ['admin', 'manager'].includes(r.role)
      )
    }
  }
  if (!authorized) return json({ error: 'Unauthorized' }, 401)

  const { data: settings } = await admin
    .from('customer_report_settings')
    .select('enabled, auto_send_enabled')
    .limit(1)
    .maybeSingle()

  if (!settings?.enabled) return json({ ok: true, skipped: 'reports_disabled' })
  if (!settings?.auto_send_enabled) {
    return json({ ok: true, skipped: 'auto_send_disabled' })
  }

  const { data: drafts, error } = await admin
    .from('customer_report_sends')
    .select('id, visit_id, recipient_email, customers(email)')
    .eq('is_draft', true)
    .order('created_at', { ascending: true })
    .limit(200)
  if (error) return json({ error: error.message }, 500)

  let sent = 0
  const skipped: string[] = []
  const failed: string[] = []

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  for (const d of drafts || []) {
    const stored = ((d as any).recipient_email as string | null)?.trim()
    const fallback = ((d as any).customers?.email as string | undefined)?.trim()
    // Only trust the stored snapshot if it's actually a valid address —
    // older drafts captured whatever was in the customer's email field (often a name).
    const recipient =
      stored && stored !== 'unknown@pending.local' && EMAIL_RE.test(stored)
        ? stored
        : fallback && EMAIL_RE.test(fallback)
          ? fallback
          : null
    if (!recipient) {
      skipped.push(d.id)
      continue
    }

    try {
      const { data, error: sendErr } = await admin.functions.invoke(
        'send-visit-report',
        {
          body: { visit_id: d.visit_id, recipient_email: recipient },
          headers: { Authorization: `Bearer ${serviceKey}` },
        }
      )
      if (sendErr || (data as any)?.error) {
        failed.push(d.id)
        await admin
          .from('customer_report_sends')
          .update({
            status: 'failed',
            error_message:
              (data as any)?.error || sendErr?.message || 'send failed',
          })
          .eq('id', d.id)
        continue
      }
      // send-visit-report writes its own send row; clear the draft.
      await admin.from('customer_report_sends').delete().eq('id', d.id)
      sent++
    } catch (e) {
      failed.push(d.id)
      console.error('auto-send error', e)
    }
  }

  return json({ ok: true, sent, skipped: skipped.length, failed: failed.length })
})