import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import { requireTenant, TenantAuthError, type TenantCaller } from '../_shared/tenant.ts'
import { appUrl } from '../_shared/app-url.ts'
import { invokeFunction } from '../_shared/invoke-function.ts'
import { parseTenantStoragePath } from '../_shared/storage-path.ts'
import { constantTimeEqual } from '../_shared/secret.ts'
import { isRecipientOnFile, loadCustomerRecipientsOnFile } from '../_shared/recipients.ts'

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

function fmtDate(d: string | null | undefined) {
  if (!d) return ''
  try {
    return new Date(d).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
  } catch {
    return d
  }
}

function generateToken() {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  // Auth: require a logged-in user
  const authHeader = req.headers.get('Authorization') || ''
  const bearer = authHeader.replace(/^Bearer\s+/i, '').trim()
  const isSystem = constantTimeEqual(bearer, serviceKey)
  let userId: string | null = null
  // Tenant the caller is allowed to read. Null only for the system
  // (service-role) caller, which has no tenant of its own and instead adopts
  // the visit's company once the visit is loaded.
  let callerCompanyId: string | null = null
  let bodyOwnsVisitOnly = false
  if (!isSystem) {
    let caller: TenantCaller
    try {
      caller = await requireTenant(req)
    } catch (err) {
      if (err instanceof TenantAuthError) {
        return json(
          {
            error:
              err.status === 401
                ? 'Unauthorized'
                : err.status === 403
                ? 'Not authorized for this visit'
                : err.message,
          },
          err.status
        )
      }
      throw err
    }
    userId = caller.userId
    callerCompanyId = caller.companyId

    // Role gate: sending company-branded customer emails is an office action.
    // Any-authenticated access turned this into a phishing relay (attacker-
    // chosen recipient) and a cross-visit read via `preview`.
    const allowedRole = ['admin', 'manager', 'office'].includes(caller.legacyRole)
    if (!allowedRole) {
      // Techs may still send reports for their OWN visits; office+ may send
      // for any visit. Enforced by the ownership pre-check below.
      bodyOwnsVisitOnly = true
    }
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }
  const visitId: string | undefined = body?.visit_id
  const overrideEmail: string | undefined = body?.recipient_email
  const previewOnly: boolean = body?.preview === true
  if (!visitId) return json({ error: 'visit_id is required' }, 400)

  // Caller-supplied recipient override is admin/manager-only — otherwise any
  // staff token could point the branded report at an arbitrary address.
  const overrideAllowed = isSystem || !bodyOwnsVisitOnly
  if (overrideEmail && !overrideAllowed) {
    delete body.recipient_email
  }

  const admin = createClient(supabaseUrl, serviceKey)

  // Load visit + location + customer.
  // The service role bypasses RLS, so the caller's tenant is the only thing
  // stopping this from resolving any visit id on the platform.
  let visitQuery = admin
    .from('visits')
    .select(
      'id, company_id, property_id, agent_id, scheduled_date, completed_at, notes, status'
    )
    .eq('id', visitId)
  if (callerCompanyId) visitQuery = visitQuery.eq('company_id', callerCompanyId)
  const { data: visit, error: vErr } = await visitQuery.maybeSingle()
  if (vErr || !visit) return json({ error: 'Visit not found' }, 404)

  // Every query below is scoped to this. For a user caller it is their own
  // tenant (already asserted against the visit); for the system caller it is
  // the visit's tenant, so settings/photos/customer can never be mixed in from
  // another company.
  const companyId: string = callerCompanyId ?? (visit.company_id as string)

  // Ownership pre-check for non-privileged callers: a tech may only touch
  // visits assigned to them (mirrors what RLS would allow them to see).
  if (bodyOwnsVisitOnly && userId && visit.agent_id !== userId) {
    return json({ error: 'Not authorized for this visit' }, 403)
  }

  const { data: location, error: locErr } = await admin
    .from('locations')
    .select(
      'id, name, address, customer_id, send_visit_reports'
    )
    .eq('id', visit.property_id)
    .eq('company_id', companyId)
    .maybeSingle()
  // The visit resolved inside this tenant, so its location exists. A discarded
  // failure reported it as "Location not found", which sends the office looking
  // for a data problem that isn't there. Nothing is emailed either way.
  if (locErr) {
    console.error('[send-visit-report] location lookup failed', {
      companyId, visitId: visit.id, error: locErr,
    })
    return json({ error: 'Could not load the pool for this visit; nothing was emailed' }, 500)
  }
  if (!location) return json({ error: 'Location not found' }, 404)

  const { data: customer, error: customerErr } = await admin
    .from('customers')
    .select('id, name, business_name, email')
    .eq('id', location.customer_id)
    .eq('company_id', companyId)
    .maybeSingle()
  // DANGEROUS. This row decides WHO the report goes to. A discarded error
  // emptied `customer?.email`, and the fallback chain below then hands the
  // decision to `overrideEmail` -- an address supplied in the request body --
  // so a transient read failure meant the address on file was never consulted
  // and a company-branded report, with photos of the customer's property and a
  // magic link to the full record, was mailed wherever the caller pointed it.
  // The same failure also nulls `customer_id` on the audit row, so the send
  // could not even be traced back afterwards.
  if (customerErr) {
    console.error('[send-visit-report] customer lookup failed', {
      companyId, visitId: visit.id, customerId: location.customer_id, error: customerErr,
    })
    return json({ error: "Could not verify the customer's email; nothing was emailed" }, 500)
  }

  const trimmedOverride = typeof overrideEmail === 'string' && overrideAllowed
    ? overrideEmail.trim()
    : ''
  if (trimmedOverride && customer?.id) {
    const { onFile, error: recErr } = await loadCustomerRecipientsOnFile(
      admin,
      companyId,
      customer.id,
      customer,
    )
    if (recErr || !onFile) {
      console.error('[send-visit-report] customer contacts lookup failed', {
        companyId,
        visitId: visit.id,
        customerId: customer.id,
        error: recErr,
      })
      return json({ error: "Could not verify the customer's contacts; nothing was emailed" }, 500)
    }
    if (!isRecipientOnFile('email', trimmedOverride, onFile)) {
      return json(
        { error: 'Recipient email must be on file for this customer (add it to customer contacts first)' },
        400,
      )
    }
  } else if (trimmedOverride && !customer?.id) {
    return json(
      { error: 'Recipient email must be on file for this customer' },
      400,
    )
  }

  const recipientEmail =
    trimmedOverride || customer?.email?.trim() || null
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/
  if (!previewOnly) {
    if (!recipientEmail) {
      return json({ error: 'No recipient email available for this customer' }, 400)
    }
    if (!EMAIL_RE.test(recipientEmail)) {
      return json(
        {
          error: `"${recipientEmail}" is not a valid email address. Fix the customer's email before sending reports.`,
        },
        400
      )
    }
  }


  // Settings
  const { data: settings, error: settingsErr } = await admin
    .from('customer_report_settings')
    .select('*')
    .eq('company_id', companyId)
    .limit(1)
    .maybeSingle()
  // DANGEROUS, and the widest-blast-radius read in this function. Discarded,
  // one failure did all of the following at once, silently:
  //   * the `enabled === false` gate below is skipped entirely, so a company
  //     that switched customer reports OFF has one mailed to their customer
  //     anyway -- a permission gate failing OPEN;
  //   * `include_photos ?? true` and `include_notes ?? true` default back ON,
  //     attaching photos and internal visit notes a tenant deliberately
  //     suppressed;
  //   * `email_subject` falls back to a generic subject line and `intro_text`
  //     and `sign_off` fall back to '', so the customer receives the tenant's
  //     branded report with an EMPTY BODY.
  // Every one of those is unrecallable once sent. Refuse.
  if (settingsErr) {
    console.error('[send-visit-report] report settings lookup failed; refusing to send with defaults', {
      companyId, visitId: visit.id, error: settingsErr,
    })
    return json(
      { error: 'Could not load your customer-report settings; nothing was emailed' },
      500
    )
  }
  if (settings && settings.enabled === false) {
    return json({ error: 'Customer reports are disabled in settings' }, 400)
  }

  // Technician name
  let techName = ''
  if (visit.agent_id) {
    const { data: tech, error: techErr } = await admin
      .from('profiles')
      .select('full_name')
      .eq('user_id', visit.agent_id)
      .eq('company_id', companyId)
      .maybeSingle()
    // BENIGN. A missing profile row is already an expected outcome, and the
    // only consequence is that {{technician_name}} renders as the generic
    // 'our technician' -- true whoever serviced the pool, and it asserts
    // nothing about the visit. Log the difference and send.
    if (techErr) {
      console.error('[send-visit-report] technician name lookup failed; report will say "our technician"', {
        companyId, visitId: visit.id, error: techErr,
      })
    }
    techName = tech?.full_name || ''
  }

  // Photos for this visit (fall back: photos for the location on that date)
  const { data: visitPhotos, error: visitPhotosErr } = await admin
    .from('location_photos')
    .select('id, photo_url, created_at')
    .eq('property_id', visit.property_id)
    .eq('visit_id', visit.id)
    .eq('company_id', companyId)
    // A trashed photo is one the company deliberately removed, and this report
    // is EMAILED to the customer. Unlike the hosted report there is no taking
    // it back once it has been sent.
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
  // No photos is a legitimate outcome, so a swallowed error reads as "the tech
  // took none" and the customer gets a service report with the evidence
  // missing. The report is still worth sending; the log is what tells anyone
  // the difference between an empty visit and a broken query.
  if (visitPhotosErr) {
    console.error('[send-visit-report] visit photo lookup failed; report will go out without photos', {
      companyId, visitId: visit.id, error: visitPhotosErr,
    })
  }

  let photos = visitPhotos || []
  if (photos.length === 0 && visit.scheduled_date) {
    const dayStart = `${visit.scheduled_date}T00:00:00`
    const dayEnd = `${visit.scheduled_date}T23:59:59`
    const { data: dayPhotos, error: dayPhotosErr } = await admin
      .from('location_photos')
      .select('id, photo_url, created_at')
      .eq('property_id', visit.property_id)
      .eq('company_id', companyId)
      // A photo taken on a work order at this pool belongs to that work order,
      // not to whichever service visit shares its day. request_id is the view's
      // name for visit_photos.work_order_id. VisitDetail's isThisVisit leaves
      // these out of the same fallback, so the customer sees what staff see.
      .is('request_id', null)
      // Same fence, over a wider set: this fallback drops `visit_id` and takes
      // every photo on the property that day, so an unfenced read here emails
      // out a withdrawn photo under an unrelated visit.
      .is('deleted_at', null)
      .gte('created_at', dayStart)
      .lte('created_at', dayEnd)
      .order('created_at', { ascending: false })
    if (dayPhotosErr) {
      console.error('[send-visit-report] same-day photo fallback failed; report will go out without photos', {
        companyId, visitId: visit.id, error: dayPhotosErr,
      })
    }
    photos = dayPhotos || []
  }

  const maxInline = settings?.max_inline_photos ?? 6
  const inlinePhotos = (settings?.include_photos ?? true)
    ? photos.slice(0, maxInline)
    : []

  // Sign each photo URL (long expiry so emails don't break)
  async function signPhoto(stored: string): Promise<string | null> {
    if (!stored) return null
    const parsed = parseTenantStoragePath(stored, companyId, ['location-photos'])
    if (!parsed) {
      console.warn('[send-visit-report] rejecting unsafe or cross-tenant photo path', {
        visitId: visit.id,
        companyId,
      })
      return null
    }
    const { data, error } = await admin.storage
      .from(parsed.bucket)
      .createSignedUrl(parsed.path, 60 * 60 * 24 * 60, {
        transform: { width: 320, height: 320, quality: 80 },
      })
    if (error) return null
    return data?.signedUrl ?? null
  }
  const signedUrls: string[] = []
  for (const p of inlinePhotos) {
    const u = await signPhoto(p.photo_url)
    if (u) signedUrls.push(u)
  }

  // Magic-link token for the public viewer page
  const token = previewOnly ? '' : generateToken()
  if (!previewOnly) {
    const { error: tokErr } = await admin
      .from('visit_report_tokens')
      .insert({ token, visit_id: visit.id, company_id: companyId })
    // This row is what the "view full report" link resolves against:
    // get-visit-report looks the token up in visit_report_tokens and answers
    // "Invalid link" when it is absent. Bound but only logged, a failed insert
    // still emailed the customer that link, and the send reported success --
    // the customer is told their report is ready and lands on "Invalid link".
    // (The customer_report_sends comment further down claims THAT row is what
    // the link resolves against. It is not; this one is.)
    if (tokErr) {
      console.error('[send-visit-report] report token insert failed; not emailing a dead link', {
        companyId, visitId: visit.id, error: tokErr,
      })
      return json({ error: 'Could not issue the report link; nothing was emailed' }, 500)
    }
  }

  // The fallback was the pre-rename Vercel host, hard-coded. It is reached
  // whenever the caller sends no Origin -- a cron run, a server-to-server
  // call -- and the link it builds is the one MAILED TO THE HOMEOWNER, so
  // the automated sends were exactly the ones pointing at the legacy host.
  const origin = req.headers.get('origin') || ''
  const viewAllUrl = origin
    ? `${origin}/r/visit/${token}`
    : `${appUrl()}/r/visit/${token}`

  // Substitution helpers
  const customerName =
    customer?.business_name?.trim() || customer?.name?.trim() || 'there'
  const customerFirstName =
    (customer?.name?.trim()?.split(/\s+/)[0]) ||
    customer?.business_name?.trim() ||
    'there'
  // This was the literal "Florida's Best Pools" for every tenant. It is
  // substituted into the email body, the default subject line, and the sign-off,
  // so every tenant but one introduced itself to its own customers under
  // another company's name. customer_report_settings above is a different
  // table and carries no company name; this is the tenant's name of record.
  const [{ data: brandSettings, error: brandSettingsErr }, { data: brandCompany, error: brandCompanyErr }] =
    await Promise.all([
      admin
        .from('company_settings')
        .select('company_name')
        .eq('company_id', companyId)
        .limit(1)
        .maybeSingle(),
      admin
        .from('companies')
        .select('name')
        .eq('id', companyId)
        .maybeSingle(),
    ])
  // Same standard as every other read in this function: an email is
  // unrecallable, so a failed lookup refuses rather than guessing. Sending
  // under the wrong company name is the exact fault being repaired.
  if (brandSettingsErr || brandCompanyErr) {
    console.error('[send-visit-report] company name lookup failed; refusing to send', {
      companyId, visitId: visit.id, error: brandSettingsErr ?? brandCompanyErr,
    })
    return json({ error: 'Could not load your company name; nothing was emailed' }, 500)
  }
  const companyName =
    brandSettings?.company_name?.trim() || brandCompany?.name?.trim() || ''
  if (!companyName) {
    console.error('[send-visit-report] tenant has no company name; refusing to send', {
      companyId, visitId: visit.id,
    })
    return json(
      { error: 'Your company profile is missing a name; set it in Company Settings. Nothing was emailed.' },
      500
    )
  }
  const visitDateStr = fmtDate(visit.completed_at || visit.scheduled_date)

  // ---- Tense-aware wording (today vs. a past service day) ----
  const TZ = 'America/New_York'
  const ymd = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d)
  const rawVisitDate = visit.completed_at || visit.scheduled_date
  let visitYmd = ''
  try {
    visitYmd = rawVisitDate
      ? String(rawVisitDate).length === 10
        ? String(rawVisitDate)
        : ymd(new Date(rawVisitDate))
      : ''
  } catch {
    visitYmd = ''
  }
  const todayYmd = ymd(new Date())
  const isToday = !!visitYmd && visitYmd === todayYmd
  let visitDayName = ''
  if (visitYmd) {
    const [y, m, d] = visitYmd.split('-').map(Number)
    visitDayName = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
      weekday: 'long',
      timeZone: 'UTC',
    })
  }
  // "today" | "on Tuesday, August 4, 2026"
  const servicedWhen = isToday
    ? 'today'
    : `on ${visitDayName ? `${visitDayName}, ` : ''}${visitDateStr}`
  const visitWhenLabel = isToday
    ? "today's visit"
    : `${visitDayName ? `${visitDayName}'s` : 'that'} visit`

  // Recommendations for this pool
  const { data: upgrades, error: upgradesErr } = await admin
    .from('recommended_upgrades')
    .select('title, description')
    .eq('property_id', location.id)
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(5)
  // DANGEROUS. An empty list here does not render as blank -- it renders as
  // the sentence "No recommendations at this time.", which is an affirmative
  // claim manufactured out of a failed query. This is where a tech's note that
  // the pump is failing or the barrier is unsafe reaches the homeowner, so a
  // discarded error told the customer in writing that their pool needs nothing.
  if (upgradesErr) {
    console.error('[send-visit-report] recommendations lookup failed; refusing to claim there are none', {
      companyId, visitId: visit.id, error: upgradesErr,
    })
    return json(
      { error: 'Could not load this pool\u2019s recommendations; nothing was emailed' },
      500
    )
  }
  const recommendationsStr =
    (upgrades || [])
      .map((u) =>
        `- ${u.title}${u.description ? ` — ${u.description}` : ''}`
      )
      .join('\n') || 'No recommendations at this time.'

  // Next scheduled visit for this pool
  const { data: nextVisit, error: nextVisitErr } = await admin
    .from('visits')
    .select('scheduled_date')
    .eq('property_id', visit.property_id)
    .eq('company_id', companyId)
    .gt('scheduled_date', visit.scheduled_date)
    .in('status', ['scheduled', 'in_progress'])
    .order('scheduled_date', { ascending: true })
    .limit(1)
    .maybeSingle()
  // Same shape as the recommendations above: no row does not render as blank,
  // it renders as "To be scheduled". A discarded failure therefore told a
  // customer on a live route that no further service is booked -- they call the
  // office, or they stop leaving the gate unlocked. A genuine absence still
  // arrives here as data: null with no error, so that case is unchanged.
  if (nextVisitErr) {
    console.error('[send-visit-report] next-visit lookup failed; refusing to claim none is booked', {
      companyId, visitId: visit.id, error: nextVisitErr,
    })
    return json(
      { error: 'Could not load the next scheduled visit; nothing was emailed' },
      500
    )
  }
  const nextVisitStr = nextVisit?.scheduled_date
    ? fmtDate(nextVisit.scheduled_date)
    : 'To be scheduled'

  const visitNotesStr = (visit.notes || '').trim() || 'No additional notes.'

  function fill(t: string | null | undefined): string {
    if (!t) return ''
    return t
      .replaceAll('{{customer_name}}', customerName)
      .replaceAll('{{customer_first_name}}', customerFirstName)
      .replaceAll('{{company_name}}', companyName)
      .replaceAll('{{visit_date}}', visitDateStr)
      .replaceAll('{{visit_day}}', visitDayName)
      .replaceAll('{{serviced_when}}', servicedWhen)
      .replaceAll('{{technician_name}}', techName || 'our technician')
      .replaceAll('{{location_name}}', location.name || '')
      .replaceAll('{{location_address}}', location.address || '')
      .replaceAll('{{visit_notes}}', visitNotesStr)
      .replaceAll('{{recommendations}}', recommendationsStr)
      .replaceAll('{{next_visit_date}}', nextVisitStr)
  }

  const subject = fill(
    settings?.email_subject ||
      'Your pool service report from {{company_name}}'
  )
  const rawIntro = settings?.intro_text || ''
  // Rewrite "today" phrasing when the report is sent for a past service day.
  function retense(t: string): string {
    if (isToday || !t) return t
    return t
      .replace(/\bserviced today\b/gi, `serviced ${servicedWhen}`)
      .replace(/\bwas serviced\b(?! on)/gi, `was serviced ${servicedWhen}`)
      .replace(/\bNotes from today\b/gi, `Notes from ${visitWhenLabel}`)
      .replace(/\bfrom today's visit\b/gi, `from ${visitWhenLabel}`)
      .replace(/\btoday's visit\b/gi, visitWhenLabel)
      .replace(/\bfrom today\b/gi, `from ${visitWhenLabel}`)
      .replace(/\btoday\b/g, servicedWhen)
  }
  const intro = retense(fill(rawIntro))
  const signOff = fill(settings?.sign_off || '')
  // Only show a separate notes block when the intro template doesn't already
  // embed the visit notes via {{visit_notes}}.
  const notes =
    (settings?.include_notes ?? true) && !rawIntro.includes('{{visit_notes}}')
      ? visit.notes || ''
      : ''

  if (previewOnly) {
    return json({
      ok: true,
      preview: {
        subject,
        intro_text: intro,
        sign_off: signOff,
        notes,
        photo_urls: signedUrls,
        photos_heading: isToday
          ? "Photos from Today's Visit"
          : `Photos from ${visitDayName ? `${visitDayName}, ` : ''}${visitDateStr}`,
        recipient_email: recipientEmail,
        customer_name: customerName,
        technician_name: techName,
        visit_date: visitDateStr,
        location_name: location.name,
        location_address: location.address,
        company_name: companyName,
      },
    })
  }

  // Insert audit record (queued)
  const { data: sendRow, error: sendRowErr } = await admin
    .from('customer_report_sends')
    .insert({
      visit_id: visit.id,
      property_id: location.id,
      customer_id: customer?.id ?? null,
      recipient_email: recipientEmail,
      sent_by: userId,
      status: 'queued',
      token,
      company_id: companyId,
    })
    .select('id')
    .maybeSingle()

  // This row is not just an audit trail: it is where `token` is stored, and
  // that token is what the "view full report" link in the email resolves
  // against. Sending after a failed insert mails the customer a link that can
  // never work, and the discarded error meant nobody found out — the send
  // reported success and only the customer saw the dead page.
  if (sendRowErr || !sendRow?.id) {
    console.error('[send-visit-report] could not record the send; not emailing a report whose link would be dead', {
      companyId,
      visitId: visit.id,
      error: sendRowErr ?? 'insert returned no row',
    })
    return json({ error: 'Could not record the report send; nothing was emailed' }, 500)
  }

  // Invoke send-transactional-email.
  //
  // NOT through `admin.functions.invoke`. `admin` is a service-role client built
  // from an `sb_secret_` key, and from supabase-js 2.112.x the functions client
  // refuses to use a new-format key as the Bearer — it sent `apikey` and NO
  // Authorization header, so send-transactional-email 401'd before its first
  // email_send_log insert and invoke collapsed that into one opaque
  // FunctionsHttpError. Not one visit report has ever been delivered.
  // invokeFunction sets the Authorization header itself with a raw fetch and
  // hands back the callee's real status and body.
  try {
    const sendRes = await invokeFunction(
      'send-transactional-email',
      {
        templateName: 'visit-report',
        recipientEmail,
        // The tenant that owns this visit. Identical to the id every query
        // above is filtered by: the caller's own company when a user JWT was
        // presented, otherwise the visit row's company_id (see where
        // `companyId` is derived). send-transactional-email refuses a send
        // with no tenant, because it cannot mint the unsubscribe token
        // without one.
        companyId,
        idempotencyKey: `visit-report-${visit.id}-${Date.now()}`,
        subject, // override
        templateData: {
          // The template used to hardcode this; it is a prop now, so it has
          // to be supplied here or the report goes out with no company on it.
          company_name: companyName,
          customer_name: customerName,
          visit_date: visitDateStr,
          technician_name: techName,
          location_name: location.name,
          location_address: location.address,
          intro_text: intro,
          sign_off: signOff,
          notes,
          photos_heading: isToday
            ? "Photos from Today's Visit"
            : `Photos from ${visitDayName ? `${visitDayName}, ` : ''}${visitDateStr}`,
          photo_urls: signedUrls,
        },
      },
      { label: `send-visit-report visit=${visit.id}` }
    )
    if (!sendRes.ok) {
      // The upstream status and body are now on the row and in the response,
      // not swallowed into "FunctionsHttpError".
      const failure = sendRes.error ?? 'send failed'
      if (sendRow?.id) {
        await admin
          .from('customer_report_sends')
          .update({ status: 'failed', error_message: failure })
          .eq('id', sendRow.id)
          .eq('company_id', companyId)
      }
      return json({ error: failure, upstream_status: sendRes.status }, 500)
    }

    if (sendRow?.id) {
      await admin
        .from('customer_report_sends')
        .update({ status: 'sent' })
        .eq('id', sendRow.id)
        .eq('company_id', companyId)
    }
    return json({ ok: true, recipient: recipientEmail, view_url: viewAllUrl })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (sendRow?.id) {
      await admin
        .from('customer_report_sends')
        .update({ status: 'failed', error_message: msg })
        .eq('id', sendRow.id)
        .eq('company_id', companyId)
    }
    return json({ error: msg }, 500)
  }
})