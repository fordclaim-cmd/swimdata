-- ============================================================================
-- Permission model reconciliation, part 2 of 2 — write path + backfill.
--
-- Runs in a separate transaction from 20260822170000, which added the six
-- dot-key values to public.grant_key. Enum values cannot be referenced in the
-- transaction that creates them, hence the split.
--
-- Two corrections over the original draft:
--   * user_grants.company_id is NOT NULL-by-convention and carries a DEFAULT of
--     auth_company_id(). A backfill run as postgres has no JWT, so that default
--     resolves to NULL and every row would land outside the tenant fence —
--     invisible to the very app that needs to read it. company_id is now taken
--     explicitly from the owning profile.
--   * The write trigger no longer swallows unknown keys. Now that the
--     vocabulary is complete, a typo must surface rather than vanish.
--
-- Idempotent: safe to re-run.
-- ============================================================================

-- 1. Write path for the public.user_permissions compat view.
create or replace function public.user_permissions_write()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  k          public.grant_key;
  v_company  uuid;
begin
  -- Unknown keys now raise (invalid_text_representation) instead of being
  -- silently dropped. This is the whole point of the fix.
  k := new.permission_key::public.grant_key;

  select company_id into v_company from public.profiles where id = new.user_id;
  if v_company is null then
    raise exception 'user_permissions: profile % has no company', new.user_id
      using errcode = 'foreign_key_violation';
  end if;

  if coalesce(new.granted, true) then
    insert into public.user_grants (company_id, profile_id, grant_key, granted_by)
    values (v_company, new.user_id, k, new.granted_by)
    on conflict (profile_id, grant_key) do nothing;
  else
    delete from public.user_grants
    where profile_id = new.user_id
      and grant_key  = k
      and company_id = v_company;
  end if;

  return new;
end
$fn$;

create or replace function public.user_permissions_del()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  delete from public.user_grants
  where profile_id = old.user_id
    and grant_key  = old.permission_key::public.grant_key;
  return old;
end
$fn$;

-- 2. Backfill. The earlier seed wrote dot-key rows through the view BEFORE the
--    enum knew those values, so its inserts were dropped on the floor — nobody
--    actually holds a row today. Seed every active profile now. Owners and
--    dispatchers bypass has_permission() by role anyway, but keeping their rows
--    in sync means the Permissions card reflects reality.
insert into public.user_grants (company_id, profile_id, grant_key)
select p.company_id, p.id, k.key::public.grant_key
from public.profiles p
cross join (values
  ('customers.create'), ('quotes.create'), ('jobs.create'),
  ('invoices.create'),  ('expenses.create'), ('reports.view')
) as k(key)
where p.active is distinct from false
  and p.company_id is not null
on conflict (profile_id, grant_key) do nothing;

comment on function public.user_permissions_write() is
  'INSTEAD OF write path for user_permissions. Raises on unknown grant_key.';
