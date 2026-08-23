-- ============================================================================
-- Permission model reconciliation (audit fix — "Permissions card never saves")
--
-- The app writes six dot-keys ('customers.create', 'quotes.create', …) to
-- public.user_permissions. That view's INSTEAD OF trigger casts the key to
-- public.grant_key and SILENTLY IGNORES unknown values, so every save reported
-- success while zero rows persisted.
--
-- Fix: extend grant_key with the six dot-keys and make the write-trigger
-- mapping explicit. Existing 8 enum values are preserved; the seeded
-- user_grants rows from baseline_02 stay valid. RLS has_permission() then
-- resolves dot-keys through the same view it already queries.
--
-- Idempotent: safe to re-run.
-- ============================================================================

-- 1. Extend the enum (ALTER TYPE .. ADD VALUE is transactional in PG ≥ 12 but
--    cannot run inside the same statement that uses the new value, so these
--    are plain statements).
alter type public.grant_key add value if not exists 'customers.create';
alter type public.grant_key add value if not exists 'quotes.create';
alter type public.grant_key add value if not exists 'jobs.create';
alter type public.grant_key add value if not exists 'invoices.create';
alter type public.grant_key add value if not exists 'expenses.create';
alter type public.grant_key add value if not exists 'reports.view';

-- 2. Rebuild the write trigger so unknown keys still fail LOUDLY now that the
--    vocabulary is complete (a typo should surface, not vanish).
create or replace function public.user_permissions_write() returns trigger language plpgsql as $fn$
declare k public.grant_key;
begin
  k := new.permission_key::public.grant_key;

  if coalesce(new.granted, true) then
    insert into public.user_grants (profile_id, grant_key, granted_by)
    values (new.user_id, k, new.granted_by) on conflict do nothing;
  else
    delete from public.user_grants
    where profile_id = new.user_id and grant_key = k;
  end if;

  return new;
end
$fn$;

-- 3. Backfill grants for every profile. The earlier seed migration wrote
--    dot-key rows through the view BEFORE this enum extension existed, so its
--    inserts were silently dropped by the trigger — nobody actually has rows.
--    Seed everyone now: admins/managers bypass has_permission() by role, but
--    keeping their rows in sync means the UI toggles reflect reality.
insert into public.user_grants (profile_id, grant_key)
select p.id, k.key::public.grant_key
from public.profiles p
cross join (values
  ('customers.create'), ('quotes.create'), ('jobs.create'),
  ('invoices.create'), ('expenses.create'), ('reports.view')
) as k(key)
where p.active is distinct from false
on conflict (profile_id, grant_key) do nothing;
