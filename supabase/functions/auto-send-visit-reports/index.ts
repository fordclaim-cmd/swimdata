import { isServiceRoleCaller } from '../_shared/service-role.ts'
import { requireTenant, TenantAuthError } from '../_shared/tenant.ts'
import { invokeFunction } from '../_shared/invoke-function.ts'
import { createClient } from 'npm:@supabase/supabase-js@2.112.4'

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
 * Runs hourly (cron `0 * * * *`). For each tenant that has switched auto-send
 * on, sends that tenant's pending draft visit reports once the clock reaches
 * the tenant's own configured hour, then clears the drafts. Tenants with
 * auto-send off keep their drafts for manual approval in the Drafts tab.
 *
 * AUTH: the scheduler (service-role bearer, or the CRON_SECRET header) runs for
 * ALL tenants; an admin/manager user runs for THEIR OWN tenant only. This
 * function mass-emails customers from our domain; anonymous triggering would
 * enable mail-bombing and deliverability damage.
 *
 * WHY IT LOOKS LIKE THIS
 * ----------------------
 * The previous version was a cross-tenant mail blast. It read ONE arbitrary
 * settings row (`.limit(1)`, no filter), and if that row said yes it selected
 * drafts with `.eq('is_draft', true)` and no company filter at all — under the
 * service role, which bypasses the tenant_fence RLS policy. Whichever settings
 * row Postgres happened to return decided whether EVERY company's customers got
 * mailed. Bolting one `.eq('company_id', x)` onto the draft query is not the
 * fix, because serving every tenant is this cron's actual job; it has to
 * iterate tenants and use each one's own settings.
 *
 * So the loop is driven by customer_report_settings, not by the drafts table.
 * A tenant with no settings row has never opted in and is therefore never
 * swept, and the only draft query that runs is one already fenced to the
 * tenant whose settings authorised it. Everything downstream — the tenant's
 * template, sender identity, company name and per-visit recipients — is
 * resolved by send-visit-report from the visit's own company_id.
 */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  const n = Math.min(ea.length, eb.length)
  for (let i = 0; i < n; i++) diff |= ea[i]! ^ eb[i]!
  return diff === 0
}

/**
 * Hour of the day (0-23) at `at` in `tz`, or null if the timezone string is
 * one Intl will not accept. Null is treated as "do not send" by the caller:
 * a company row with a garbage timezone must not fall back to UTC and mail its
 * customers at the wrong time of day.
 */
function localHour(tz: string, at: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      hour12: false,
    }).formatToParts(at)
    const raw = parts.find((p) => p.type === 'hour')?.value
    const n = raw === undefined ? NaN : Number(raw)
    // Some ICU builds render midnight as "24" under hour12:false.
    return Number.isFinite(n) ? n % 24 : null
  } catch {
    return null
  }
}

/** Per tenant, not per run: one busy company must not consume another's budget. */
const PER_TENANT_DRAFT_LIMIT = 200

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type TenantResult = {
  company_id: string
  sent: number
  skipped: number
  failed: number
  reason?: string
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

  // scopeCompanyId === null means "every tenant", and only the scheduler can
  // reach it. A human caller is pinned to their own company: previously any
  // admin or manager of any tenant could trigger a platform-wide mail-out.
  //
  // The scheduler sends the service-role key as a Bearer token and no
  // x-cron-secret header. CRON_SECRET is not configured on this project, so the
  // secret branch never matches and the service-role branch is what runs.
  let scopeCompanyId: string | null = null
  let isCron = false
  if (isServiceRoleCaller(authHeader, serviceKey)) {
    isCron = true
  } else if (
    cronSecret &&
    safeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)
  ) {
    isCron = true
  } else {
    try {
      const caller = await requireTenant(req, { roles: ['admin', 'manager'] })
      scopeCompanyId = caller.companyId
    } catch (err) {
      if (err instanceof TenantAuthError) {
        return json(
          { error: err.status === 401 ? 'Unauthorized' : 'Forbidden' },
          err.status
        )
      }
      throw err
    }
  }

  // The settings table IS the tenant list for this job. The previous version
  // discarded this query's error, which is how a missing auto_send_enabled
  // column silently presented as "reports disabled" instead of a 500.
  let settingsQuery = admin
    .from('customer_report_settings')
    .select('company_id, enabled, auto_send_enabled, auto_send_hour')
  if (scopeCompanyId) settingsQuery = settingsQuery.eq('company_id', scopeCompanyId)
  const { data: settingsRows, error: settingsErr } = await settingsQuery
  if (settingsErr) return json({ error: settingsErr.message }, 500)

  // Timezones for the hour gate, fetched once for the tenants we may serve.
  const companyIds = [
    ...new Set((settingsRows ?? []).map((s) => s.company_id as string)),
  ]
  const tzByCompany = new Map<string, string>()
  if (isCron && companyIds.length) {
    const { data: companies, error: coErr } = await admin
      .from('companies')
      .select('id, timezone')
      .in('id', companyIds)
    if (coErr) return json({ error: coErr.message }, 500)
    for (const c of companies ?? []) {
      tzByCompany.set(c.id as string, (c.timezone as string) || '')
    }
  }

  const now = new Date()
  const tenants: TenantResult[] = []
  let sent = 0
  let skipped = 0
  let failed = 0

  for (const s of settingsRows ?? []) {
    const companyId = s.company_id as string
    const t: TenantResult = { company_id: companyId, sent: 0, skipped: 0, failed: 0 }
    const stop = (reason: string) => {
      t.reason = reason
      tenants.push(t)
    }

    if (!s.enabled) {
      stop('reports_disabled')
      continue
    }
    if (!s.auto_send_enabled) {
      stop('auto_send_disabled')
      continue
    }

    // The scheduler fires every hour for the whole platform; auto_send_hour is
    // what makes "6 PM" mean 6 PM where the tenant actually is. A human caller
    // asked for it now, so only the cron path waits for the hour.
    if (isCron) {
      const tz = tzByCompany.get(companyId) ?? ''
      const hour = tz ? localHour(tz, now) : null
      if (hour === null) {
        stop('unknown_timezone')
        continue
      }
      if (hour !== (s.auto_send_hour ?? 18)) {
        stop('not_send_hour')
        continue
      }
    }

    // The tenant fence. Reached only for a company whose OWN settings row
    // authorised this run.
    const { data: drafts, error: draftErr } = await admin
      .from('customer_report_sends')
      .select('id, visit_id, recipient_email, customer_id')
      .eq('company_id', companyId)
      .eq('is_draft', true)
      .order('created_at', { ascending: true })
      .limit(PER_TENANT_DRAFT_LIMIT)
    if (draftErr) {
      stop(`draft_query_failed: ${draftErr.message}`)
      continue
    }
    if (!drafts?.length) {
      stop('no_drafts')
      continue
    }

    // Fallback addresses. These used to arrive through a `customers(email)`
    // embed hung off the draft query, so the join silently inherited that
    // query's missing tenant filter; fetched separately, the filter is visible
    // and enforced.
    const customerIds = [
      ...new Set(
        drafts
          .map((d) => d.customer_id as string | null)
          .filter((id): id is string => !!id)
      ),
    ]
    const emailByCustomer = new Map<string, string>()
    if (customerIds.length) {
      const { data: custs, error: custErr } = await admin
        .from('customers')
        .select('id, email')
        .eq('company_id', companyId)
        .in('id', customerIds)
      if (custErr) {
        stop(`customer_lookup_failed: ${custErr.message}`)
        continue
      }
      for (const c of custs ?? []) {
        if (c.email) emailByCustomer.set(c.id as string, String(c.email))
      }
    }

    for (const d of drafts) {
      const stored = (d.recipient_email as string | null)?.trim()
      const fallback = d.customer_id
        ? emailByCustomer.get(d.customer_id as string)?.trim()
        : undefined
      // Only trust the stored snapshot if it's actually a valid address —
      // older drafts captured whatever was in the customer's email field (often a name).
      const recipient =
        stored && stored !== 'unknown@pending.local' && EMAIL_RE.test(stored)
          ? stored
          : fallback && EMAIL_RE.test(fallback)
            ? fallback
            : null
      if (!recipient) {
        t.skipped++
        continue
      }

      try {
        // send-visit-report resolves the tenant from the visit itself when the
        // caller is the service role, and customer_report_sends is joined to
        // visits by a composite (company_id, visit_id) FK — so the visit behind
        // this draft is guaranteed to be in `companyId`, and the branding,
        // template and sender identity it applies are that tenant's own.
        // send-visit-report is pinned `verify_jwt = true`, and it also compares
        // the bearer against SUPABASE_SERVICE_ROLE_KEY to decide this is the
        // system caller (which is what lets it adopt the visit's tenant). The
        // `headers: { Authorization: ... }` that used to sit on
        // `admin.functions.invoke` here did not survive supabase-js 2.112.x,
        // whose functions client will not put a new-format (`sb_secret_`) key on
        // the wire as the Bearer. invokeFunction sets that header itself with a
        // raw fetch, and surfaces the callee's status and body instead of
        // collapsing everything into one opaque FunctionsHttpError.
        const sendRes = await invokeFunction(
          'send-visit-report',
          { visit_id: d.visit_id, recipient_email: recipient },
          { label: `auto-send-visit-reports company=${companyId} visit=${d.visit_id}` }
        )
        if (!sendRes.ok) {
          t.failed++
          await admin
            .from('customer_report_sends')
            .update({
              status: 'failed',
              error_message: sendRes.error ?? 'send failed',
            })
            .eq('id', d.id)
            .eq('company_id', companyId)
          continue
        }
        // send-visit-report writes its own send row; clear the draft.
        await admin
          .from('customer_report_sends')
          .delete()
          .eq('id', d.id)
          .eq('company_id', companyId)
        t.sent++
      } catch (e) {
        t.failed++
        console.error('auto-send error', companyId, d.id, e)
      }
    }

    tenants.push(t)
    sent += t.sent
    skipped += t.skipped
    failed += t.failed
  }

  return json({
    ok: true,
    mode: isCron ? 'all_tenants' : 'single_tenant',
    sent,
    skipped,
    failed,
    tenants,
  })
})
