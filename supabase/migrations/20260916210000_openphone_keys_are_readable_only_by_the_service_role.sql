-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-16.
-- Apply it BEFORE any company's own OpenPhone key is stored, that is, before
-- the first public.tenant_integrations row with provider 'openphone' and a
-- config.api_key. Until then there is nothing to expose: production had 0
-- rows in tenant_integrations on 2026-09-16 and nothing in src writes one.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
--
-- ============================================================================
-- OPENPHONE KEYS ARE READABLE ONLY BY THE SERVICE ROLE
--
-- WHAT WAS WRONG
--   IP-03 made tenant_integrations.config.api_key the place each company's
--   own OpenPhone (Quo) key lives: quo-comms, send-document-sms,
--   send-autopay-link, process-automations and openphone-backfill all read it
--   through supabase/functions/_shared/openphone.ts. That key opens the whole
--   OpenPhone workspace -- every call transcript and text, and sending as the
--   business.
--
--   The table's only SELECT policy, tenant_select, is
--     for select to authenticated using (company_id = auth_company_id())
--   with no role check, and authenticated holds SELECT on every column. So
--   any signed-in member of the company, technicians and read-only users
--   included, could read the key straight through PostgREST
--   (GET /rest/v1/tenant_integrations?select=config). That gets around the
--   office-and-up gate quo-comms and send-document-sms enforce. The compat
--   view public.integrations (security_invoker) reads config's access_token
--   and refresh_token the same way.
--
-- THE FIX
--   1. authenticated keeps SELECT on every column of tenant_integrations but
--      config. anon loses SELECT altogether; tenant_select is for
--      authenticated only, so anon never saw a row, but it held the grant.
--      `revoke select (config)` also clears any column-level grant a table
--      revoke would leave behind.
--   2. anon and authenticated lose SELECT on public.integrations. Once config
--      is closed the security_invoker view already fails for them; the revoke
--      says so up front and still holds if security_invoker is ever turned
--      off.
--   3. At most one active openphone row per company, so the functions'
--      `.limit(1).maybeSingle()` can never pick between two keys. Only
--      openphone: public.integrations carries a user_id per row, so other
--      providers may have several rows per company.
--
-- WHO STILL READS config
--   The service role, and nobody else. All five functions above read the key
--   with a service-role client (requireTenant's, or createClient with
--   SUPABASE_SERVICE_ROLE_KEY), before and after this, so none of them
--   changes behaviour; src/test/edge-security/openphone-credential-wiring
--   .test.ts rule 7 holds them to it. delete-users deletes through
--   public.integrations as the service role. Nothing in src reads either
--   relation. src/test/edge-security/openphone-key-storage.test.ts checks this
--   file and that no later migration grants config back.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   Writes are untouched: the role fence (20260827120000) already denies every
--   authenticated INSERT, UPDATE and DELETE on tenant_integrations, so keys
--   are stored with the service role. The key is not encrypted at rest.
--
-- PROOF
--   Dry run on production 2026-09-16: these statements inside begin ... and a
--   DO block ending in raise exception, so all of it rolled back (checked
--   afterwards: grants unchanged, index absent). Inside it:
--     has_column_privilege authenticated: config f; id, company_id, provider,
--       external_id, active, created_at t; whole table f; integrations f
--     anon: config f, any column f, integrations f
--     service_role: config t, integrations t
--     set role authenticated: the six columns read fine; config and
--       integrations.access_token raise "permission denied"
--     set role anon: "permission denied for table tenant_integrations"
--     set role service_role: config and integrations.access_token read fine
--     index created as
--       UNIQUE ... (company_id) WHERE (active AND (provider = 'openphone'))
-- ============================================================================

revoke select on public.tenant_integrations from anon, authenticated;
revoke select (config) on public.tenant_integrations from anon, authenticated;
grant select (id, company_id, provider, external_id, active, created_at)
  on public.tenant_integrations to authenticated;

revoke select on public.integrations from anon, authenticated;

create unique index if not exists tenant_integrations_one_active_openphone_key
  on public.tenant_integrations (company_id) where active and provider = 'openphone';
