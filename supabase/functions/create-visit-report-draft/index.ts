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
 * Creates a DRAFT customer report row for a completed visit when the
 * pool is opted-in to visit reports. Does NOT send email — a manager/admin
 * must approve & send it from the Drafts tab.
 * Idempotent: returns existing draft if one already exists for the visit.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!

  const authHeader = req.headers.get('Authorization') || ''
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: { user } } = await userClient.auth.getUser()
  if (!user) return json({ error: 'Unauthorized' }, 401)

  let body: any
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
  const visitId: string | undefined = body?.visit_id
  if (!visitId) return json({ error: 'visit_id is required' }, 400)

  const admin = createClient(supabaseUrl, serviceKey)

  // Check if draft already exists
  const { data: existing } = await admin
    .from('customer_report_sends')
    .select('id, is_draft, status')
    .eq('visit_id', visitId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (existing) {
    return json({ ok: true, draft_id: existing.id, existed: true })
  }

  // Load visit
  const { data: visit } = await admin
    .from('visits')
    .select('id, location_id, agent_id')
    .eq('id', visitId)
    .maybeSingle()
  if (!visit) return json({ error: 'Visit not found' }, 404)

  // Load location & opt-in
  const { data: location } = await admin
    .from('locations')
    .select('id, customer_id, send_visit_reports')
    .eq('id', visit.location_id)
    .maybeSingle()
  if (!location) return json({ error: 'Location not found' }, 404)
  if (!location.send_visit_reports) {
    return json({ ok: true, skipped: 'pool_not_opted_in' })
  }

  // Load customer email
  const { data: customer } = await admin
    .from('customers')
    .select('id, email')
    .eq('id', location.customer_id)
    .maybeSingle()

  const recipient = customer?.email?.trim() || ''

  const { data: inserted, error: insErr } = await admin
    .from('customer_report_sends')
    .insert({
      visit_id: visit.id,
      location_id: location.id,
      customer_id: customer?.id ?? null,
      recipient_email: recipient || 'unknown@pending.local',
      sent_by: user.id,
      status: 'draft',
      is_draft: true,
    })
    .select('id')
    .maybeSingle()

  if (insErr) return json({ error: insErr.message }, 500)

  // Best-effort activity log so admins see a notification
  try {
    await admin.from('activity_log').insert({
      user_id: user.id,
      action: 'draft_pending',
      entity_type: 'visit_report',
      entity_id: visit.id,
      entity_label: 'Visit report draft awaiting approval',
      metadata: { draft_id: inserted?.id, location_id: location.id },
    })
  } catch (_) { /* non-fatal */ }

  return json({ ok: true, draft_id: inserted?.id })
})