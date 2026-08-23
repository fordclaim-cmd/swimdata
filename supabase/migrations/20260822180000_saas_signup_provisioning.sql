-- ============================================================================
-- SaaS Phase B1 — self-serve signup provisioning (OnePolerApp)
--
-- Replaces the Feb-era single-company handle_new_user. On every new auth
-- user this creates, in one definer transaction:
--   company  (trialing, trial_ends_at = now() + 14 days)
--   profile  (role owner, record_scope all)
--   user_grants rows (compat layer used by the app's permission checks)
--
-- The user's JWT is stamped with company_id/role by the existing
-- custom_access_token_hook, so RLS tenantize() machinery just works.
--
-- Failure policy: provisioning problems must never block authentication.
-- Every step is wrapped; worst case the user exists with their own
-- fallback company and can be repaired in the dashboard.
--
-- CORRECTED 2026-08-23. Two defects kept this from ever working:
--   1. It referenced `raw_user_meta_data` bare. PL/pgSQL does not resolve
--      unqualified identifiers to NEW's fields, so the function raised
--      42703 "column raw_user_meta_data does not exist" on the first signup.
--      Now `new.raw_user_meta_data`.
--   2. It inserted grant_key 'admin.all', which is not a member of the
--      public.grant_key enum. The insert was swallowed by an exception
--      handler, so every owner ended up with zero grants. Now seeds the six
--      real dot-keys added in 20260822170000.
-- Both were masked because the migration itself was never applied — signup
-- ran with NO trigger at all, producing auth users with no company and no
-- profile, which the role resolver then defaulted to technician.
-- ============================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_company_name text;
  v_owner_name   text;
  v_base_slug    text;
  v_slug         text;   -- citext lives in the extensions schema; text casts on insert
  v_company_id   uuid;
  v_attempt      int;
begin
  v_company_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'company_name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    'My Pool Company'
  );
  v_owner_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), '');

  -- slug: derived from the company name, uniquified with -2, -3, ...
  v_base_slug := btrim(
    regexp_replace(lower(v_company_name), '[^a-z0-9]+', '-', 'gi'),
    '-'
  );
  if v_base_slug is null or length(v_base_slug) = 0 then
    v_base_slug := 'company';
  end if;
  v_base_slug := left(v_base_slug, 40);

  -- Bounded: 25 polite attempts, then a guaranteed-unique suffix.
  for v_attempt in 1..26 loop
    if v_attempt = 1 then
      v_slug := v_base_slug;
    elsif v_attempt <= 25 then
      v_slug := v_base_slug || '-' || v_attempt::text;
    else
      v_slug := left(v_base_slug, 30) || '-' || substr(gen_random_uuid()::text, 1, 8);
    end if;

    begin
      insert into public.companies (name, slug, status, trial_ends_at)
      values (v_company_name, v_slug, 'trialing', now() + interval '14 days')
      returning id into v_company_id;
      exit;
    exception when unique_violation then
      v_company_id := null;
    end;
  end loop;

  if v_company_id is null then
    -- Never orphan a user: last-resort company on a random slug.
    insert into public.companies (name, slug, status, trial_ends_at)
    values (
      v_company_name,
      left(v_base_slug, 24) || '-' || substr(gen_random_uuid()::text, 1, 12),
      'trialing', now() + interval '14 days'
    )
    returning id into v_company_id;
  end if;

  begin
    insert into public.profiles (id, company_id, full_name, email, role, record_scope)
    values (
      new.id, v_company_id, v_owner_name,
      new.email,
      'owner', 'all'
    )
    on conflict (id) do update
      set company_id   = excluded.company_id,
          role         = excluded.role,
          record_scope = excluded.record_scope;
  exception when others then
    raise warning 'handle_new_user: profile insert failed for %: %', new.id, sqlerrm;
  end;

  begin
    insert into public.user_grants (company_id, profile_id, grant_key)
    select v_company_id, new.id, k.key::public.grant_key
    from (values
      ('customers.create'), ('quotes.create'), ('jobs.create'),
      ('invoices.create'),  ('expenses.create'), ('reports.view')
    ) as k(key)
    on conflict (profile_id, grant_key) do nothing;
  exception when others then
    -- The owner role check is authoritative regardless of grant rows, so a
    -- failure here must not break signup.
    raise warning 'handle_new_user: grant seed skipped for %: %', new.id, sqlerrm;
  end;

  return new;
end
$fn$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

comment on function public.handle_new_user() is
  'SaaS signup provisioning: company (14d trial) + owner profile + grants. Never blocks auth.';
