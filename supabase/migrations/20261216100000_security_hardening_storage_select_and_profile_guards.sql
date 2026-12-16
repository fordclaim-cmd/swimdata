-- ============================================================================
-- SECURITY HARDENING: STORAGE PREFIX CHECK, SELECT ROLE FENCES, PROFILE GUARDS,
-- AND TENANT-FENCED VISIT GPS STAMPING
--
-- Held migration — review and apply alongside the edge-function deploy.
--
-- Includes:
--   1. NOT VALID CHECK constraint on public.visit_photos.storage_path enforcing
--      the tenant-scoped bucket prefix `location-photos/<company_id>/...` and
--      forbidding path traversal on all new writes without breaking legacy rows.
--   2. RESTRICTIVE FOR SELECT policies restricting sensitive token/suppression/
--      intelligence tables to back-office roles (owner, dispatcher, office).
--      Every policy restates `company_id = (select public.auth_company_id())`
--      so supabase/tests/tenant_isolation.sql assertion 9 remains satisfied.
--   3. Hardened public.guard_role_escalation() trigger blocking authenticated
--      non-owner users from flipping `active` or self-clearing
--      `must_change_password` via direct PostgREST updates, paired with a safe
--      SECURITY DEFINER RPC public.clear_my_must_change_password() for the
--      ForcePasswordChange flow.
--   4. Multi-tenant public.stamp_visit_location_gps(p_visit_id, p_lat, p_lng)
--      SECURITY DEFINER RPC fenced explicitly to `company_id = auth_company_id()`
--      and staff roles (blocking read_only and cross-tenant visits).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. visit_photos.storage_path tenant-prefix CHECK (NOT VALID)
-- ---------------------------------------------------------------------------
alter table public.visit_photos
  drop constraint if exists visit_photos_storage_path_tenant_prefix_chk;

alter table public.visit_photos
  add constraint visit_photos_storage_path_tenant_prefix_chk
  check (
    storage_path like ('location-photos/' || company_id::text || '/%')
    and position('..' in storage_path) = 0
    and position('\' in storage_path) = 0
  ) not valid;

-- ---------------------------------------------------------------------------
-- 2. RESTRICTIVE FOR SELECT fences on sensitive back-office tables
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  tables text[] := array[
    'client_portal_tokens',
    'visit_report_tokens',
    'email_unsubscribe_tokens',
    'suppressed_emails',
    'call_intelligence_reports'
  ];
begin
  foreach t in array tables loop
    if exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relkind = 'r'
        and c.relname = t
    ) then
      execute format('drop policy if exists role_fence_select on public.%I', t);
      execute format(
        $pol$
        create policy role_fence_select on public.%I
          as restrictive for select
          to authenticated
          using (
            company_id = (select public.auth_company_id())
            and (select public.has_company_role(array['owner','dispatcher','office']))
          )
        $pol$,
        t
      );
    else
      raise notice 'role_fence_select: skipping missing table %', t;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Hardened guard_role_escalation() + safe clear_my_must_change_password()
-- ---------------------------------------------------------------------------
create or replace function public.guard_role_escalation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_caller_company uuid := public.auth_company_id();
  v_is_owner       boolean := public.has_company_role(array['owner']);
  v_clearing_pw    boolean := current_setting('app.clearing_must_change_password', true) = '1';
begin
  if (new.role is distinct from old.role or new.record_scope is distinct from old.record_scope)
     and not v_is_owner
     and v_caller_company is not null then
    raise exception 'only an owner may change role or record_scope'
      using errcode = 'insufficient_privilege';
  end if;

  if new.company_id is distinct from old.company_id then
    raise exception 'a user cannot be moved between companies'
      using errcode = 'insufficient_privilege';
  end if;

  if new.active is distinct from old.active
     and not v_is_owner
     and v_caller_company is not null then
    raise exception 'only an owner may change profile active status'
      using errcode = 'insufficient_privilege';
  end if;

  if new.must_change_password is distinct from old.must_change_password
     and not v_is_owner
     and v_caller_company is not null
     and not (
       v_clearing_pw
       and new.id = auth.uid()
       and old.must_change_password = true
       and new.must_change_password = false
     ) then
    raise exception 'must_change_password can only be changed by an owner or via clear_my_must_change_password()'
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end $fn$;

revoke all on function public.guard_role_escalation() from public, anon, authenticated;

-- Safe self-service RPC for ForcePasswordChange after supabase.auth.updateUser({ password }).
-- Verifies the caller's auth.uid() and tenant and sets a transaction-local GUC
-- so guard_role_escalation() permits clearing only their own flag.
create or replace function public.clear_my_must_change_password()
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid        uuid := auth.uid();
  v_company_id uuid := public.auth_company_id();
begin
  if v_uid is null or v_company_id is null then
    raise exception 'Not authenticated' using errcode = 'insufficient_privilege';
  end if;

  perform set_config('app.clearing_must_change_password', '1', true);

  update public.profiles
     set must_change_password = false,
         updated_at = now()
   where id = v_uid
     and company_id = v_company_id
     and must_change_password = true;

  return found;
end $fn$;

revoke all on function public.clear_my_must_change_password() from public, anon;
grant execute on function public.clear_my_must_change_password() to authenticated;

comment on function public.clear_my_must_change_password() is
  'Allows an authenticated user to clear must_change_password on their own '
  'profile row within auth_company_id() after completing ForcePasswordChange.';

-- ---------------------------------------------------------------------------
-- 4. Multi-tenant stamp_visit_location_gps RPC
-- ---------------------------------------------------------------------------
create or replace function public.stamp_visit_location_gps(
  p_visit_id uuid,
  p_lat double precision,
  p_lng double precision
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid         uuid := auth.uid();
  v_company_id  uuid := public.auth_company_id();
  v_property_id uuid;
begin
  if v_uid is null
     or v_company_id is null
     or not public.has_company_role(array['owner','dispatcher','office','tech']) then
    raise exception 'Not allowed to save pool GPS location'
      using errcode = 'insufficient_privilege';
  end if;

  if p_visit_id is null
     or p_lat is null or p_lng is null
     or p_lat < -90 or p_lat > 90
     or p_lng < -180 or p_lng > 180 then
    raise exception 'Invalid GPS coordinates'
      using errcode = '22023';
  end if;

  select v.property_id
    into v_property_id
    from public.visits v
   where v.id = p_visit_id
     and v.company_id = v_company_id
     and (
       public.has_company_role(array['owner','dispatcher','office'])
       or v.agent_id = v_uid
     );

  if v_property_id is null then
    raise exception 'This stop is not assigned to you'
      using errcode = 'insufficient_privilege';
  end if;

  update public.properties
     set latitude = p_lat,
         longitude = p_lng,
         updated_at = now()
   where id = v_property_id
     and company_id = v_company_id
     and (latitude is null or longitude is null);

  return found;
end $fn$;

revoke all on function public.stamp_visit_location_gps(uuid, double precision, double precision)
  from public, anon;
grant execute on function public.stamp_visit_location_gps(uuid, double precision, double precision)
  to authenticated;

comment on function public.stamp_visit_location_gps(uuid, double precision, double precision) is
  'Stamps missing latitude/longitude on a property from an assigned field visit. '
  'Fenced to auth_company_id() and staff roles (blocks read_only and cross-tenant visits).';
