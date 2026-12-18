import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { invokeFunction } from '../_shared/invoke-function.ts'
import { requireTenant, TenantAuthError } from '../_shared/tenant.ts'
import { constantTimeEqual } from '../_shared/secret.ts'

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

// NO DEFAULT RECIPIENTS, deliberately.
//
// This used to fall back to two named addresses at floridasbestpools.com -- a
// different company. Combined with the un-scoped visit query below, an
// unconfigured install would mail EVERY tenant's missed-visit report to two
// people who are not their staff. Unconfigured now means "refuse to run",
// which is the only safe reading of "nobody told me who to tell".

const TZ = 'America/New_York'

function localDate(d = new Date()): string {
  // YYYY-MM-DD in Florida local time
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

function prettyDate(iso: string): string {
  const [y, m, day] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

/**
 * Daily internal alert: lists stops scheduled for the day that were never
 * completed. Customer reports are only generated on completion, so these
 * pools got no service email — the office needs to know.
 *
 * AUTH: requires either the CRON_SECRET header (scheduled runs) or an
 * authenticated admin/manager user. Previously any caller holding the PUBLIC
 * anon key could trigger this and redirect the ops report (customer names,
 * addresses, tech assignments) to arbitrary attacker-chosen addresses.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(supabaseUrl, serviceKey)

  const cronSecret = Deno.env.get('CRON_SECRET') ?? ''
  const isCron = !!cronSecret && constantTimeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)

  let callerCompanyId: string | null = null
  if (!isCron) {
    try {
      const caller = await requireTenant(req, { roles: ['owner', 'dispatcher'] })
      callerCompanyId = caller.companyId
    } catch (err) {
      if (err instanceof TenantAuthError) {
        return json({ error: err.status === 401 ? 'Unauthorized' : 'Forbidden' }, err.status)
      }
      console.error('missed-visit-alerts: auth failed', err)
      return json({ error: 'Could not verify permissions' }, 500)
    }
  }

  let body: Record<string, unknown> = {}
  try {
    body = await req.json()
  } catch {
    // cron may post an empty body
  }

  const date = (body.date as string) || localDate()
  // Recipients come ONLY from configuration — never from the request body,
  // so this endpoint cannot be used to exfiltrate the report.
  const configuredRecipients = (Deno.env.get('MISSED_VISIT_ALERT_RECIPIENTS') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!configuredRecipients.length) {
    console.error('MISSED_VISIT_ALERT_RECIPIENTS is not set; refusing to send')
    return json({ error: 'Alert recipients are not configured.' }, 503)
  }
  const to = configuredRecipients

  // Scope to one tenant. This function reads `visits` with the service role,
  // which BYPASSES RLS, so without an explicit predicate the report spans every
  // company on the platform. There is no per-tenant fan-out yet, so a single
  // company must be named; see MISSED_VISIT_ALERT_COMPANY_ID.
  const alertCompanyId = (Deno.env.get('MISSED_VISIT_ALERT_COMPANY_ID') || '').trim()
  if (!alertCompanyId) {
    console.error('MISSED_VISIT_ALERT_COMPANY_ID is not set; refusing to send')
    return json({ error: 'Alert company is not configured.' }, 503)
  }

  // Human callers must belong to the configured alert company so another
  // tenant's owner/dispatcher cannot trigger alerts for or probe this tenant.
  if (callerCompanyId && callerCompanyId !== alertCompanyId) {
    return json({ error: 'Forbidden' }, 403)
  }

  const { data: visits, error } = await admin
    .from('visits')
    .select(
      'id, status, scheduled_time, agent_id, locations(name, address)'
    )
    .eq('scheduled_date', date)
    .eq('company_id', alertCompanyId)
    .limit(500)
  if (error) return json({ error: error.message }, 500)

  const all = visits || []
  const agentIds = [...new Set(all.map((v: any) => v.agent_id).filter(Boolean))]
  const names = new Map<string, string>()
  if (agentIds.length) {
    // Name enrichment, not a gate — the missed visits are the point of the
    // report and are worth sending without names. But a discarded error here
    // empties `names`, and the old rendering then printed "Unassigned" for
    // every stop, including the ones that DO have an agent_id. That is an ops
    // alert asserting "nobody was sent to this pool" when somebody was; the
    // office chases a scheduling ghost. Log it, keep going, and never let an
    // absent name be rendered as an absent assignment (see below).
    const { data: profs, error: profsErr } = await admin
      .from('profiles')
      .select('id, full_name')
      .eq('company_id', alertCompanyId)
      .in('id', agentIds)
    if (profsErr) {
      console.error('missed-visit-alerts: technician name lookup failed', {
        date,
        agentCount: agentIds.length,
        error: profsErr,
      })
    }
    for (const p of profs || []) names.set(p.id, p.full_name || '')
  }
  const missed = all.filter(
    (v: any) => v.status === 'scheduled' || v.status === 'in_progress'
  )

  if (missed.length === 0) {
    return json({ ok: true, date, total: all.length, missed: 0, sent: 0 })
  }

  // Whose alert this is. The template used to state the platform
  // operator's name outright, regardless of which tenant
  // MISSED_VISIT_ALERT_COMPANY_ID actually points at. This is an internal
  // alert, so a failed lookup drops the name rather than dropping the alert.
  const [
    { data: brandSettings, error: brandSettingsErr },
    { data: brandCompany, error: brandCompanyErr },
  ] = await Promise.all([
    admin
      .from('company_settings')
      .select('company_name')
      .eq('company_id', alertCompanyId)
      .limit(1)
      .maybeSingle(),
    admin.from('companies').select('name').eq('id', alertCompanyId).maybeSingle(),
  ])
  // The alert itself matters more than the name on it, so a failed lookup
  // degrades to an unnamed footer instead of suppressing the alert -- but it
  // is logged, because otherwise it is indistinguishable from an unnamed tenant.
  if (brandSettingsErr || brandCompanyErr) {
    console.error('[missed-visit-alerts] company name lookup failed; alert sent unbranded', {
      companyId: alertCompanyId,
      error: brandSettingsErr ?? brandCompanyErr,
    })
  }
  const alertCompanyName =
    brandSettings?.company_name?.trim() || brandCompany?.name?.trim() || ''

  const templateData = {
    company_name: alertCompanyName,
    report_date: prettyDate(date),
    total_scheduled: all.length,
    missed_count: missed.length,
    visits: missed.map((v: any) => ({
      location_name: v.locations?.name || 'Unnamed pool',
      address: v.locations?.address || '',
      // "Unassigned" is a claim about the schedule and is only ever made when
      // the visit genuinely has no agent. A missing NAME for a real agent_id
      // is a claim about this function, and says so.
      technician_name: !v.agent_id
        ? 'Unassigned'
        : names.get(v.agent_id) || 'Name unavailable',
      scheduled_time: v.scheduled_time
        ? String(v.scheduled_time).slice(0, 5)
        : '',
      status: v.status,
    })),
  }

  let sentCount = 0
  let failedCount = 0
  for (const recipient of to) {
    try {
      const sendRes = await invokeFunction(
        'send-transactional-email',
        {
          templateName: 'missed-visits-internal',
          recipientEmail: recipient,
          companyId: alertCompanyId,
          // one alert per recipient per day, even if the job re-runs
          idempotencyKey: `missed-visits:${date}:${recipient}`,
          templateData,
        },
        { label: `missed-visit-alerts ${date} -> ${recipient}` }
      )
      if (sendRes.ok) {
        sentCount += 1
      } else {
        failedCount += 1
        console.error(`missed-visit alert to ${recipient} failed:`, {
          status: sendRes.status,
          error: sendRes.error,
        })
      }
    } catch (e) {
      failedCount += 1
      console.error(`missed-visit alert to ${recipient} threw:`, e)
    }
  }

  return json({
    ok: failedCount === 0,
    date,
    total: all.length,
    missed: missed.length,
    sent: sentCount,
    failed: failedCount,
  })
})
