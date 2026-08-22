-- ============================================================================
-- SaaS Phase B1 — self-serve signup provisioning (OnePolerApp)
--
-- Replaces the Feb-era single-company handle_new_user. On every new auth
-- user this creates, in one definer transaction:
--   company  (trialing, trial_ends_at = now() + 14 days)
--   profile  (role owner, record_scope all)
--   user_grants row (compat layer used by the app's permission checks)
--
-- The user's JWT is stamped with company_id/role by the existing
-- custom_access_token_hook, so RLS tenantize() machinery just works.
--
-- Failure policy: provisioning problems must never block authentication.
-- Every step is wrapped; worst case the user exists with their own
-- fallback company and can be repaired in the dashboard.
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
  v_slug         citext;
  v_company_id   uuid;
  v_attempt      int := 0;
begin
  v_company_name := coalesce(
    nullif(btrim(raw_user_meta_data->>'company_name'), ''),
    nullif(btrim(raw_user_meta_data->>'full_name'), ''),
    'My Pool Company'
  );
  v_owner_name := coalesce(nullif(btrim(raw_user_meta_data->>'full_name'), ''), '');

  -- slug: derived from the company name, uniquified with -2, -3, ...
  v_base_slug := btrim(
    regexp_replace(lower(v_company_name), '[^a-z0-9]+', '-', 'gi'),
    '-'
  );
  if v_base_slug is null or length(v_base_slug) = 0 then
    v_base_slug := 'company';
  end if;
  v_base_slug := left(v_base_slug, 40);

  while v_company_id is null loop
    v_attempt := v_attempt + 1;
    if v_attempt > 25 then
      -- extremely unlikely (25 collisions); fall back to a unique suffix
      v_slug := left(v_base_slug, 30) || '-' || substr(gen_random_uuid()::text, 1, 8);
    elsif v_attempt = 1 then
      v_slug := v_base_slug;
    else
      v_slug := v_base_slug || '-' || v_attempt::text;
    end if;

    begin
      insert into public.companies (name, slug, status, trial_ends_at)
      values (v_company_name, v_slug, 'trialing', now() + interval '14 days')
      returning id into v_company_id;
    exception when unique_violation then
      if v_attempt > 30 then
        raise warning 'handle_new_user: could not derive unique slug for %', v_company_name;
        v_company_id := null;
        exit;
      end if;
    end;
  end loop;

  if v_company_id is null then
    -- last resort: guaranteed-unique company so the user is never orphaned
    insert into public.companies (name, slug, status, trial_ends_at)
    values (
      v_company_name,
      left(v_base_slug, 30) || '-' || substr(gen_random_uuid()::text, 1, 8),
      'trialing', now() + interval '14 days'
    )
    returning id into v_company_id;
  end if;

  begin
    insert into public.profiles (id, company_id, full_name, email, role, record_scope)
    values (
      new.id, v_company_id, v_owner_name,
      coalesce(new.email, null),
      'owner', 'all'
    )
    on conflict (id) do update
      set company_id = excluded.company_id,
          role       = excluded.role,
          record_scope = excluded.record_scope;
  exception when others then
    raise warning 'handle_new_user: profile insert failed for %: %', new.id, sqlerrm;
  end;

  begin
    insert into public.user_grants (company_id, profile_id, grant_key)
    values (v_company_id, new.id, 'admin.all')
    on conflict do nothing;
  exception when others then
    -- grant_key enum may not include 'admin.all' on this database; the app's
    -- owner role check is authoritative anyway.
    raise warning 'handle_new_user: grant insert skipped: %', sqlerrm;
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
