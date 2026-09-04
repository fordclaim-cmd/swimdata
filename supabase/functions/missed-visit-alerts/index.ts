import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { invokeFunction } from '../_shared/invoke-function.ts'
import { publishableKey } from "../_shared/anon-key.ts";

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
  if (cronSecret && safeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)) {
    authorized = true
  } else if (authHeader.startsWith('Bearer ')) {
    const jwt = authHeader.slice(7).trim()
    const anon = createClient(supabaseUrl, publishableKey())
    const { data: userData, error: userErr } = await anon.auth.getUser(jwt)
    if (!userErr && userData.user) {
      // This read IS the permission gate. Discarding the error would leave
      // `roles` null, `authorized` false, and answer a valid admin with a bare
      // 401 — indistinguishable from a bad token, so the operator re-issues
      // credentials for what is actually a broken table read. Say which it is.
      const { data: roles, error: rolesErr } = await admin
        .from('user_roles')
        .select('role')
        .eq('user_id', userData.user.id)
      if (rolesErr) {
        console.error('missed-visit-alerts: role lookup failed', {
          userId: userData.user.id,
          error: rolesErr,
        })
        return json({ error: 'Could not verify permissions' }, 500)
      }
      authorized = (roles || []).some((r: any) =>
        ['admin', 'manager'].includes(r.role)
      )
    }
  }
  if (!authorized) return json({ error: 'Unauthorized' }, 401)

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

  const results: Record<string, string> = {}
  for (const recipient of to) {
    try {
      // The `headers: { Authorization: ... }` that used to sit on this
      // `admin.functions.invoke` call did NOT save it. From supabase-js 2.112.x
      // the functions client is built with `omitApiKeyAsBearer: true` and, for a
      // new-format (`sb_secret_`) key, will not put the key on the wire as the
      // Bearer — so this hop reached send-transactional-email with no usable
      // Authorization and 401'd before the first email_send_log insert. invoke
      // then reported it as one opaque FunctionsHttpError with no status and no
      // body, so `results[recipient]` said "failed: FunctionsHttpError" and the
      // job looked like a transport problem. invokeFunction owns the header and
      // returns the callee's real status and body.
      const sendRes = await invokeFunction(
        'send-transactional-email',
        {
          templateName: 'missed-visits-internal',
          recipientEmail: recipient,
          // The tenant this alert is about. Same id every query above is
          // filtered by, so the alert and the unsubscribe token it mints are
          // filed under the company whose visits were actually missed. This
          // is a cron job with no caller JWT, so the tenant comes from
          // MISSED_VISIT_ALERT_COMPANY_ID, which is checked non-empty at the
          // top of this function.
          companyId: alertCompanyId,
          // one alert per recipient per day, even if the job re-runs
          idempotencyKey: `missed-visits:${date}:${recipient}`,
          templateData,
        },
        { label: `missed-visit-alerts ${date} -> ${recipient}` }
      )
      results[recipient] = sendRes.ok ? 'sent' : `failed: ${sendRes.error}`
      if (!sendRes.ok) {
        console.error(`missed-visit alert to ${recipient} failed:`, {
          status: sendRes.status,
          error: sendRes.error,
        })
      }
    } catch (e) {
      results[recipient] = `failed: ${(e as Error).message}`
      console.error(`missed-visit alert to ${recipient} threw:`, e)
    }
  }

  return json({
    ok: true,
    date,
    total: all.length,
    missed: missed.length,
    results,
  })
})
