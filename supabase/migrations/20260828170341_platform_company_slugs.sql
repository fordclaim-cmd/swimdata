-- Platform console: which tenants are seeded fixtures
-- =============================================================================
-- WHY THIS EXISTS
--   The platform console is about to show money: MRR, ARR, ARPA, trial
--   pipeline, revenue at risk. Every one of those numbers is arithmetically
--   correct and economically fictional right now, because 23 of the 26 rows in
--   public.companies were created by scripts/seed-platform-tenants.sql. All ten
--   tenants that count as PAYING today are seeded rows, so real MRR from real
--   customers is $0.00 against a headline of $748.00.
--
--   A revenue tile that cannot tell those apart is the failure the
--   REVENUE_NOT_PLUMBED note in src/lib/platform-console.ts was written to
--   prevent, one step further along. So the console needs exactly one more fact
--   per tenant: is this row a fixture. That fact is companies.slug --
--   seed-platform-tenants.sql prefixes every row it creates with "seed-" and
--   deletes exactly `slug like 'seed-%'` on undo, so the slug IS the marker
--   (the seeded names read like real pool companies; the name is not).
--
-- WHY A SECOND FUNCTION RATHER THAN A WIDER ROSTER
--   public.platform_company_roster already returns 19 columns and is the single
--   definition of lifecycle_state. Adding `slug` to it means DROP + CREATE of
--   its RETURN TABLE, and widening the matching TS row type would break the
--   object-literal fixtures in both platform console test files. A separate
--   two-column function costs one extra round trip, cannot regress the roster,
--   and keeps the lifecycle CASE defined in exactly one place.
--
-- THE SECURITY ARGUMENT IS STILL THE RETURN TYPE
--   An id and the SUBSCRIBER company's own slug. There is no shape of WHERE
--   clause that makes this yield a customer, property, address, phone or email
--   -- the rowtype cannot express one. Same three in-database checks as the
--   roster, and the same audit row written in the same transaction as the read.
--
-- CONCURRENCY
--   Additive only. Nothing here alters or drops platform_company_roster,
--   platform_admins, platform_admin_audit, or any existing table or policy.
-- =============================================================================

begin;

create or replace function public.platform_company_slugs(p_actor uuid)
returns table (
  company_id uuid,
  slug       text
)
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  -- Unconditional, like the roster's. A service-role caller is precisely the
  -- caller being defended against: the edge function holds that key, and its
  -- whole job is to prove which human is behind the request before it gets here.
  if p_actor is null then
    raise exception 'platform_company_slugs: actor is required'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (select 1 from public.platform_admins pa where pa.user_id = p_actor) then
    raise exception 'platform_company_slugs: % is not a platform admin', p_actor
      using errcode = 'insufficient_privilege';
  end if;

  -- If this is ever reached with a real JWT, the caller may only act as
  -- themselves. Belt to the EXECUTE-revoked braces.
  if auth.uid() is not null and auth.uid() <> p_actor then
    raise exception 'platform_company_slugs: actor % does not match caller %',
      p_actor, auth.uid()
      using errcode = 'insufficient_privilege';
  end if;

  -- Same transaction as the read. There is no path that returns rows without
  -- leaving a row here.
  insert into public.platform_admin_audit (actor_user_id, action, target_company_id, params)
  values (p_actor, 'platform_company_slugs', null, jsonb_build_object('at', now()));

  -- Same ordering as platform_company_roster, so a caller can zip the two
  -- results positionally if it ever wants to, though the client joins on id.
  -- companies.slug is a DOMAIN, not text. The declared return type is text,
  -- so this cast is required: without it the body does not match its own
  -- rowtype and the migration fails to apply. The first attempt at this
  -- migration did exactly that -- it was committed to the repo while the
  -- database never got the function, so the console's fixtures action
  -- would have 404'd in production.
  return query
  select c.id, c.slug::text
  from public.companies c
  order by c.created_at;
end;
$$;

comment on function public.platform_company_slugs(uuid) is
  'Companion to platform_company_roster: one row per company, id + the '
  'SUBSCRIBER company''s own slug and nothing else. Exists so the platform '
  'console can separate seeded fixture tenants (scripts/seed-platform-tenants'
  '.sql prefixes every row it creates with "seed-") from real customers, and '
  'therefore state how much of the headline MRR is real. Same allow-list '
  'checks and same audit row as the roster; the two-column return type is the '
  'security boundary.';

-- EXECUTE revoked from every client-facing role. The only callers left are
-- postgres and service_role -- a migration, or the platform-console edge
-- function, which authenticates the human before it calls this.
revoke all on function public.platform_company_slugs(uuid) from public;
revoke all on function public.platform_company_slugs(uuid) from anon;
revoke all on function public.platform_company_slugs(uuid) from authenticated;
grant execute on function public.platform_company_slugs(uuid) to service_role;

commit;
