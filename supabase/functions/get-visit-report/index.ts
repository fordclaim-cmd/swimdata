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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405)

  const url = new URL(req.url)
  const token = url.searchParams.get('token')
  if (!token) return json({ error: 'token required' }, 400)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(supabaseUrl, serviceKey)

  const { data: tok } = await admin
    .from('visit_report_tokens')
    .select('visit_id, expires_at')
    .eq('token', token)
    .maybeSingle()
  if (!tok) return json({ error: 'Invalid link' }, 404)
  if (new Date(tok.expires_at) < new Date()) {
    return json({ error: 'This link has expired' }, 410)
  }

  const { data: visit } = await admin
    .from('visits')
    .select('id, company_id, property_id, agent_id, scheduled_date, completed_at, notes, status, visit_type')
    .eq('id', tok.visit_id)
    .maybeSingle()
  if (!visit) return json({ error: 'Visit not found' }, 404)

  const { data: location } = await admin
    .from('locations')
    .select('id, name, address, customer_id')
    .eq('id', visit.property_id)
    .maybeSingle()

  const { data: customer } = location
    ? await admin
        .from('customers')
        .select('name, business_name')
        .eq('id', location.customer_id)
        .maybeSingle()
    : { data: null as any }

  let techName = ''
  if (visit.agent_id) {
    const { data: t } = await admin
      .from('profiles')
      .select('full_name')
      .eq('user_id', visit.agent_id)
      .maybeSingle()
    techName = t?.full_name || ''
  }

  // All photos for this visit; fall back to same-day location photos
  let { data: photos } = await admin
    .from('location_photos')
    .select('id, photo_url, caption, created_at')
    .eq('property_id', visit.property_id)
    .eq('visit_id', visit.id)
    .order('created_at', { ascending: false })

  if (!photos || photos.length === 0) {
    if (visit.scheduled_date) {
      const dayStart = `${visit.scheduled_date}T00:00:00`
      const dayEnd = `${visit.scheduled_date}T23:59:59`
      const r = await admin
        .from('location_photos')
        .select('id, photo_url, caption, created_at')
        .eq('property_id', visit.property_id)
        .gte('created_at', dayStart)
        .lte('created_at', dayEnd)
        .order('created_at', { ascending: false })
      photos = r.data || []
    } else photos = []
  }

  async function sign(stored: string, w = 1200): Promise<string | null> {
    if (!stored) return null
    if (/^https?:\/\//.test(stored)) return stored
    const slash = stored.indexOf('/')
    if (slash < 0) return null
    const bucket = stored.slice(0, slash)
    const path = stored.slice(slash + 1)
    const { data } = await admin.storage
      .from(bucket)
      .createSignedUrl(path, 60 * 60, { transform: { width: w, quality: 85 } })
    return data?.signedUrl ?? null
  }

  const signedPhotos = await Promise.all(
    (photos || []).map(async (p) => ({
      id: p.id,
      url: await sign(p.photo_url, 1200),
      thumb: await sign(p.photo_url, 400),
      caption: p.caption,
      created_at: p.created_at,
    }))
  )

  // Chemical readings, if any, for this visit
  const { data: readings } = await admin
    .from('chemical_readings')
    .select('*')
    .eq('visit_id', visit.id)

  // This runs on the service-role client, which bypasses RLS — so the tenant has to be
  // named explicitly. Without the filter a customer of one pool company could be shown
  // another company's name and phone number on their own service report.
  const { data: companySettings } = await admin
    .from('company_settings')
    .select('company_name, phone, email, website')
    .eq('company_id', visit.company_id)
    .maybeSingle()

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
    company_name: companySettings?.company_name ?? '',
    company_phone: companySettings?.phone ?? '',
    company_email: companySettings?.email ?? '',
    company_website: companySettings?.website ?? '',
  })
})