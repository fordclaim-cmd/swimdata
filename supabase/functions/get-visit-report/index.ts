import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import {
  clientIp,
  enforceRateLimits,
  rateLimitedResponse,
} from '../_shared/rate-limit.ts'
import { parseTenantStoragePath } from '../_shared/storage-path.ts'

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

// A read that FAILED is not a read that came back empty. This endpoint is
// unauthenticated and runs on the service role, and everything it returns is
// shown to a customer as a statement of fact about their pool service. Where a
// failed query would silently subtract content from that report -- or answer
// "invalid link" for a link that is fine -- say so and let them retry, rather
// than publishing a quietly incomplete report they cannot tell from a complete
// one.
function unavailable(where: string, error: unknown) {
  console.error(`[get-visit-report] ${where} read failed`, error)
  return json(
    { error: 'This report is temporarily unavailable. Please try the link again shortly.' },
    503
  )
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405)

  const url = new URL(req.url)
  const token = url.searchParams.get('token')
  if (!token) return json({ error: 'token required' }, 400)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(supabaseUrl, serviceKey)

  // ── RATE LIMIT ──
  //
  // BEFORE the token lookup, on purpose. This endpoint's whole job is to say
  // whether a token is good, and it says so with a 404 -- the audit walked 25
  // consecutive guesses and got 25 clean answers and zero 429s. Limiting after
  // the lookup would leave that oracle intact and merely slow it; limiting
  // first means a guesser learns nothing beyond "throttled", which is what a
  // valid token gets too at the same rate.
  //
  // The numbers come from what opening a report actually costs:
  //   * token, 30/minute. One homeowner tapping the link in their email makes
  //     ONE call; the photos it references are fetched from storage, not from
  //     here. Thirty covers a shared family link, a couple of reloads on a
  //     flaky connection, and a preview fetch, with an order of magnitude to
  //     spare -- while capping what a leaked link can be used to scrape.
  //   * IP, 60/minute. This is the enumeration ceiling, and it is the rule
  //     that matters here: every guess is a DIFFERENT token, so the token rule
  //     alone would never fire against a scanner. Two report opens a minute
  //     sustained is already an unusual household; an office NAT running four
  //     at once still fits. Layered, per the audit's note that user/account
  //     plus IP beats trusting either one.
  // A BURST window and a SUSTAINED window, because a burst window alone is not
  // a rate limit. Verified against the deployed function: 37 requests paced one
  // per ~1.75s produced ZERO 429s, because 60/minute is exactly 1/second and a
  // patient caller never crosses it. That is 86,400 service-role reads a day
  // from one address, indefinitely, entirely within the rules.
  //
  // Enumerating a report is not the risk being priced here -- visit_report_tokens
  // are 24 CSPRNG bytes, so guessing one is infeasible no matter how long anyone
  // is given. The sustained rule exists for COST: this endpoint runs on the
  // service role and does up to seven reads plus storage signing per call.
  //
  // 600/hour per IP is ten opens a minute averaged over an hour. A household
  // re-reading its report, an office NAT with several customers opening links
  // after a morning route, and a link shared round a family all fit inside it
  // comfortably; a paced scraper hits it in ten minutes.
  const limit = await enforceRateLimits(admin, [
    { scope: 'get-visit-report:ip', identity: clientIp(req), limit: 60, windowSeconds: 60 },
    { scope: 'get-visit-report:ip:hour', identity: clientIp(req), limit: 600, windowSeconds: 3600 },
    { scope: 'get-visit-report:token', identity: token, limit: 30, windowSeconds: 60 },
    { scope: 'get-visit-report:token:hour', identity: token, limit: 120, windowSeconds: 3600 },
  ])
  if (!limit.allowed) {
    console.warn('[get-visit-report] rate limited', { rule: limit.rejectedBy })
    return rateLimitedResponse(limit, corsHeaders)
  }

  const { data: tok, error: tokErr } = await admin
    .from('visit_report_tokens')
    .select('visit_id, expires_at')
    .eq('token', token)
    .maybeSingle()
  // This read IS the access gate. Discarded, a failure became `tok = null` and
  // answered "Invalid link" -- telling a customer holding a perfectly good link
  // that it is bad, and hiding a broken gate behind a plausible message.
  if (tokErr) return unavailable('token', tokErr)
  if (!tok) return json({ error: 'Invalid link' }, 404)
  if (new Date(tok.expires_at) < new Date()) {
    return json({ error: 'This link has expired' }, 410)
  }

  const { data: visit, error: visitErr } = await admin
    .from('visits')
    .select('id, company_id, property_id, agent_id, scheduled_date, completed_at, notes, status, visit_type')
    .eq('id', tok.visit_id)
    .maybeSingle()
  // The token resolved, so the visit exists. "Visit not found" here meant the
  // read broke, and told the customer their service call never happened.
  if (visitErr) return unavailable('visit', visitErr)
  if (!visit) return json({ error: 'Visit not found' }, 404)

  // Whose company this report belongs to. This used to be the string
  // "Florida's Best Pools", unconditionally, for every tenant -- on a page the
  // homeowner opens from a link with no login. Read it from the tenant that
  // actually performed the visit.
  const [
    { data: brandSettings, error: brandSettingsErr },
    { data: brandCompany, error: brandCompanyErr },
  ] = await Promise.all([
    admin
      .from('company_settings')
      .select('company_name')
      .eq('company_id', visit.company_id)
      .limit(1)
      .maybeSingle(),
    admin
      .from('companies')
      .select('name')
      .eq('id', visit.company_id)
      .maybeSingle(),
  ])
  // A blank name is better than someone else's name, and better than a 503:
  // the header band and the thank-you line both read fine without it, and the
  // homeowner is already looking at this report. So this one degrades rather
  // than refusing. It still logs, because a failed lookup and a tenant that
  // genuinely has no name both come out as '' and are otherwise identical.
  if (brandSettingsErr || brandCompanyErr) {
    console.error('[get-visit-report] company name lookup failed; report renders unbranded', {
      companyId: visit.company_id,
      visitId: visit.id,
      error: brandSettingsErr ?? brandCompanyErr,
    })
  }
  const companyName =
    brandSettings?.company_name?.trim() || brandCompany?.name?.trim() || ''

  const { data: location, error: locErr } = await admin
    .from('locations')
    .select('id, name, address, customer_id')
    .eq('id', visit.property_id)
    .maybeSingle()
  // Which pool this report is about. A failure blanked the name and address and
  // then skipped the customer lookup entirely, producing an unattributed report.
  if (locErr) return unavailable('location', locErr)

  let customer: { name: string | null; business_name: string | null } | null = null
  if (location) {
    const { data: cust, error: custErr } = await admin
      .from('customers')
      .select('name, business_name')
      .eq('id', location.customer_id)
      .maybeSingle()
    if (custErr) return unavailable('customer', custErr)
    customer = cust
  }

  let techName = ''
  if (visit.agent_id) {
    const { data: t, error: techErr } = await admin
      .from('profiles')
      .select('full_name')
      .eq('user_id', visit.agent_id)
      .maybeSingle()
    // BENIGN. A profile row can legitimately be missing, so a blank technician
    // name is already an expected outcome here and nothing downstream branches
    // on it -- it renders as an empty line. Log the difference and continue.
    if (techErr) {
      console.error('[get-visit-report] technician name lookup failed', techErr)
    }
    techName = t?.full_name || ''
  }

  // All photos for this visit; fall back to same-day location photos
  const { data: visitPhotos, error: photosErr } = await admin
    .from('location_photos')
    .select('id, photo_url, caption, created_at')
    .eq('property_id', visit.property_id)
    .eq('visit_id', visit.id)
    // A trashed photo is one the company deliberately removed. This report is
    // CUSTOMER-FACING, so serving it here republishes exactly what they took
    // down -- and the customer has no way to tell it was withdrawn.
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
  // DANGEROUS, and not merely a missing gallery: the emptiness this failure
  // produced was the condition for the fallback below, which drops `visit_id`
  // and sweeps up EVERY photo on the property for that calendar day. A broken
  // visit-scoped read therefore published another visit's photos -- a different
  // tech's separate call, or a repair job -- as the record of this one. Only
  // widen the search for a query that genuinely returned no rows.
  if (photosErr) return unavailable('visit photos', photosErr)

  let photos = visitPhotos ?? []
  if (photos.length === 0 && visit.scheduled_date) {
    const dayStart = `${visit.scheduled_date}T00:00:00`
    const dayEnd = `${visit.scheduled_date}T23:59:59`
    const { data: dayPhotos, error: dayPhotosErr } = await admin
      .from('location_photos')
      .select('id, photo_url, caption, created_at')
      .eq('property_id', visit.property_id)
      // A photo taken on a work order at this pool belongs to that work order,
      // not to whichever service visit shares its day. request_id is the view's
      // name for visit_photos.work_order_id. VisitDetail's isThisVisit leaves
      // these out of the same fallback, so the customer sees what staff see.
      .is('request_id', null)
      // Same fence as the visit-scoped read above, and it matters MORE here:
      // this fallback has dropped `visit_id`, so it sweeps every photo on the
      // property for the day. Without the fence, deleting a photo from one
      // visit could surface it under a different one.
      .is('deleted_at', null)
      .gte('created_at', dayStart)
      .lte('created_at', dayEnd)
      .order('created_at', { ascending: false })
    if (dayPhotosErr) return unavailable('same-day photos', dayPhotosErr)
    photos = dayPhotos ?? []
  }

  // A photo that fails to sign returns null and is filtered out of the gallery
  // below, so a discarded storage error DELETED photos from the report: the
  // customer saw three of five and had no way to know two were missing.
  let signingFailed = false
  async function sign(stored: string, w = 1200): Promise<string | null> {
    if (!stored) return null
    const parsed = parseTenantStoragePath(stored, visit.company_id, ['location-photos'])
    if (!parsed) {
      console.warn('[get-visit-report] rejecting unsafe or cross-tenant photo path', {
        visitId: visit.id,
        companyId: visit.company_id,
      })
      return null
    }
    const { data, error } = await admin.storage
      .from(parsed.bucket)
      .createSignedUrl(parsed.path, 60 * 60, { transform: { width: w, quality: 85 } })
    if (error) {
      console.error('[get-visit-report] could not sign photo', {
        bucket: parsed.bucket,
        path: parsed.path,
        error,
      })
      signingFailed = true
      return null
    }
    return data?.signedUrl ?? null
  }

  const signedPhotos = await Promise.all(
    photos.map(async (p) => ({
      id: p.id,
      url: await sign(p.photo_url, 1200),
      thumb: await sign(p.photo_url, 400),
      caption: p.caption,
      created_at: p.created_at,
    }))
  )
  if (signingFailed) {
    return unavailable('photo signing', 'one or more photos could not be signed')
  }

  // Chemical readings, if any, for this visit
  const { data: readings, error: readingsErr } = await admin
    .from('chemical_readings')
    .select('*')
    .eq('visit_id', visit.id)
  // `readings || []` renders as "no chemistry was taken on this visit". That is
  // a claim about the service performed, not an absence of decoration, and the
  // customer cannot tell it apart from a visit where none was recorded.
  if (readingsErr) return unavailable('chemical readings', readingsErr)

  return json({
    visit: {
      id: visit.id,
      visit_date: visit.completed_at || visit.scheduled_date,
      visit_type: visit.visit_type,
      notes: visit.notes,
      status: visit.status,
    },
    location: {
      name: location?.name || '',
      address: location?.address || '',
    },
    customer_name:
      customer?.business_name?.trim() || customer?.name?.trim() || '',
    technician_name: techName,
    photos: signedPhotos.filter((p) => p.url),
    readings: readings || [],
    company_name: companyName,
  })
})