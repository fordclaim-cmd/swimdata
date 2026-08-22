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

const DEFAULT_RECIPIENTS = [
  'doug@floridasbestpools.com',
  'matt@floridasbestpools.com',
]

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
  const to = configuredRecipients.length ? configuredRecipients : DEFAULT_RECIPIENTS

  const { data: visits, error } = await admin
    .from('visits')
    .select(
      'id, status, scheduled_time, agent_id, locations(name, address)'
    )
    .eq('scheduled_date', date)
    .limit(500)
  if (error) return json({ error: error.message }, 500)

  const all = visits || []
  const agentIds = [...new Set(all.map((v: any) => v.agent_id).filter(Boolean))]
  const names = new Map<string, string>()
  if (agentIds.length) {
    const { data: profs } = await admin
      .from('profiles')
      .select('id, full_name')
      .in('id', agentIds)
    for (const p of profs || []) names.set(p.id, p.full_name || '')
  }
  const missed = all.filter(
    (v: any) => v.status === 'scheduled' || v.status === 'in_progress'
  )

  if (missed.length === 0) {
    return json({ ok: true, date, total: all.length, missed: 0, sent: 0 })
  }

  const templateData = {
    report_date: prettyDate(date),
    total_scheduled: all.length,
    missed_count: missed.length,
    visits: missed.map((v: any) => ({
      location_name: v.locations?.name || 'Unnamed pool',
      address: v.locations?.address || '',
      technician_name: names.get(v.agent_id) || 'Unassigned',
      scheduled_time: v.scheduled_time
        ? String(v.scheduled_time).slice(0, 5)
        : '',
      status: v.status,
    })),
  }

  const results: Record<string, string> = {}
  for (const recipient of to) {
    try {
      const { data, error: sendErr } = await admin.functions.invoke(
        'send-transactional-email',
        {
          body: {
            templateName: 'missed-visits-internal',
            recipientEmail: recipient,
            // one alert per recipient per day, even if the job re-runs
            idempotencyKey: `missed-visits:${date}:${recipient}`,
            templateData,
          },
          headers: { Authorization: `Bearer ${serviceKey}` },
        }
      )
      const err = sendErr?.message || (data as any)?.error
      results[recipient] = err ? `failed: ${err}` : 'sent'
      if (err) console.error(`missed-visit alert to ${recipient} failed:`, err)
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
