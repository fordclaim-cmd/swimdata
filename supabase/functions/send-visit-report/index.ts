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
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!

  // Auth: require a logged-in user
  const authHeader = req.headers.get('Authorization') || ''
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  })
  const {
    data: { user },
    error: userErr,
  } = await userClient.auth.getUser()
  if (userErr || !user) return json({ error: 'Unauthorized' }, 401)

  let body: any
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }
  const visitId: string | undefined = body?.visit_id
  const overrideEmail: string | undefined = body?.recipient_email
  if (!visitId) return json({ error: 'visit_id is required' }, 400)

  const admin = createClient(supabaseUrl, serviceKey)

  // Load visit + location + customer
  const { data: visit, error: vErr } = await admin
    .from('visits')
    .select(
      'id, location_id, agent_id, scheduled_date, completed_at, notes, status'
    )
    .eq('id', visitId)
    .maybeSingle()
  if (vErr || !visit) return json({ error: 'Visit not found' }, 404)

  const { data: location } = await admin
    .from('locations')
    .select(
      'id, name, address, customer_id, send_visit_reports'
    )
    .eq('id', visit.location_id)
    .maybeSingle()
  if (!location) return json({ error: 'Location not found' }, 404)

  const { data: customer } = await admin
    .from('customers')
    .select('id, name, business_name, email')
    .eq('id', location.customer_id)
    .maybeSingle()

  const recipientEmail =
    overrideEmail?.trim() || customer?.email?.trim() || null
  if (!recipientEmail) {
    return json({ error: 'No recipient email available for this customer' }, 400)
  }

  // Settings
  const { data: settings } = await admin
    .from('customer_report_settings')
    .select('*')
    .limit(1)
    .maybeSingle()
  if (settings && settings.enabled === false) {
    return json({ error: 'Customer reports are disabled in settings' }, 400)
  }

  // Technician name
  let techName = ''
  if (visit.agent_id) {
    const { data: tech } = await admin
      .from('profiles')
      .select('full_name')
      .eq('user_id', visit.agent_id)
      .maybeSingle()
    techName = tech?.full_name || ''
  }

  // Photos for this visit (fall back: photos for the location on that date)
  const { data: visitPhotos } = await admin
    .from('location_photos')
    .select('id, photo_url, created_at')
    .eq('location_id', visit.location_id)
    .eq('visit_id', visit.id)
    .order('created_at', { ascending: false })

  let photos = visitPhotos || []
  if (photos.length === 0 && visit.scheduled_date) {
    const dayStart = `${visit.scheduled_date}T00:00:00`
    const dayEnd = `${visit.scheduled_date}T23:59:59`
    const { data: dayPhotos } = await admin
      .from('location_photos')
      .select('id, photo_url, created_at')
      .eq('location_id', visit.location_id)
      .gte('created_at', dayStart)
      .lte('created_at', dayEnd)
      .order('created_at', { ascending: false })
    photos = dayPhotos || []
  }

  const maxInline = settings?.max_inline_photos ?? 6
  const inlinePhotos = (settings?.include_photos ?? true)
    ? photos.slice(0, maxInline)
    : []

  // Sign each photo URL (long expiry so emails don't break)
  async function signPhoto(stored: string): Promise<string | null> {
    if (!stored) return null
    if (stored.startsWith('http://') || stored.startsWith('https://')) return stored
    const slash = stored.indexOf('/')
    if (slash < 0) return null
    const bucket = stored.slice(0, slash)
    const path = stored.slice(slash + 1)
    const { data, error } = await admin.storage
      .from(bucket)
      .createSignedUrl(path, 60 * 60 * 24 * 60, {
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
  const token = generateToken()
  const { error: tokErr } = await admin
    .from('visit_report_tokens')
    .insert({ token, visit_id: visit.id })
  if (tokErr) console.error('token insert error', tokErr)

  const origin = req.headers.get('origin') || ''
  const viewAllUrl = origin
    ? `${origin}/r/visit/${token}`
    : `${Deno.env.get("APP_BASE_URL") ?? ""}/r/visit/${token}`

  // Substitution helpers
  const customerName =
    customer?.business_name?.trim() || customer?.name?.trim() || 'there'
  const { data: companySettings } = await admin
    .from('company_settings')
    .select('company_name')
    .maybeSingle()
  const companyName = companySettings?.company_name || 'Your pool service'
  const visitDateStr = fmtDate(visit.completed_at || visit.scheduled_date)

  function fill(t: string | null | undefined): string {
    if (!t) return ''
    return t
      .replaceAll('{{customer_name}}', customerName)
      .replaceAll('{{company_name}}', companyName)
      .replaceAll('{{visit_date}}', visitDateStr)
      .replaceAll('{{technician_name}}', techName || 'our technician')
      .replaceAll('{{location_name}}', location.name || '')
  }

  const subject = fill(
    settings?.email_subject ||
      'Your pool service report from {{company_name}}'
  )
  const intro = fill(settings?.intro_text || '')
  const signOff = fill(settings?.sign_off || '')
  const notes = (settings?.include_notes ?? true) ? visit.notes || '' : ''

  // Insert audit record (queued)
  const { data: sendRow } = await admin
    .from('customer_report_sends')
    .insert({
      visit_id: visit.id,
      location_id: location.id,
      customer_id: customer?.id ?? null,
      recipient_email: recipientEmail,
      sent_by: user.id,
      status: 'queued',
      token,
    })
    .select('id')
    .maybeSingle()

  // Invoke send-transactional-email
  try {
    const { error: sendErr } = await admin.functions.invoke(
      'send-transactional-email',
      {
        body: {
          templateName: 'visit-report',
          recipientEmail,
          idempotencyKey: `visit-report-${visit.id}-${Date.now()}`,
          subject, // override
          templateData: {
            customer_name: customerName,
            visit_date: visitDateStr,
            technician_name: techName,
            location_name: location.name,
            location_address: location.address,
            intro_text: intro,
            sign_off: signOff,
            notes,
            photo_urls: signedUrls,
            view_all_url: viewAllUrl,
          },
        },
      }
    )
    if (sendErr) {
      if (sendRow?.id) {
        await admin
          .from('customer_report_sends')
          .update({ status: 'failed', error_message: sendErr.message })
          .eq('id', sendRow.id)
      }
      return json({ error: sendErr.message }, 500)
    }

    if (sendRow?.id) {
      await admin
        .from('customer_report_sends')
        .update({ status: 'sent' })
        .eq('id', sendRow.id)
    }
    return json({ ok: true, recipient: recipientEmail, view_url: viewAllUrl })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (sendRow?.id) {
      await admin
        .from('customer_report_sends')
        .update({ status: 'failed', error_message: msg })
        .eq('id', sendRow.id)
    }
    return json({ error: msg }, 500)
  }
})