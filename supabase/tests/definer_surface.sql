-- ============================================================================
-- SECURITY DEFINER SURFACE
--
-- Lists every SECURITY DEFINER function in `public` that anon or authenticated
-- can EXECUTE, and fails if that set has grown or widened since it was last
-- reviewed.
--
-- Run:  psql "$DATABASE_URL" -f supabase/tests/definer_surface.sql
-- Also runs automatically at the end of supabase/tests/role_fence.sql, which
-- \i's this file. Read-only: it opens no transaction and writes nothing, so it
-- is safe to include anywhere.
--
-- Exits non-zero on the first new or widened entry, so it works as a CI gate.
--
-- WHY THIS FILE EXISTS
--   A SECURITY DEFINER function runs as its owner. RLS does not apply inside
--   it, so the 75 byte-identical tenant_all policies -- the thing this schema's
--   tenancy actually rests on -- are simply not in the picture. The function
--   body IS the fence, and if the body takes an id from the request and trusts
--   it, there is no fence at all.
--
--   That exact shape has now produced SEVEN findings in this repository. The
--   seventh (2026-08-31, audit blocker 4) was four at once:
--     has_role(uuid,text)              a role oracle over every user on the platform
--     get_own_agent_type(uuid)         "own" by convention only
--     acquire_route_edit_lock(...,uuid) any caller could sign a lock with your name
--     check_route_stop_drops()         no arguments AND no company predicate: read
--                                      and wrote route data for every tenant
--   Three of the four were found by re-running the sweep rather than by reading
--   the audit's list, which is the argument for automating it.
--
-- HOW TO USE IT WHEN IT FAILS
--   It failing means a new SECURITY DEFINER function became reachable from a
--   browser, an existing one changed signature, or one that was
--   authenticated-only is now anon-reachable. None of those are wrong by
--   themselves. What is required is that somebody READ THE BODY and answer one
--   question:
--
--       Does this function accept a user_id, company_id or entity id from the
--       caller and use it WITHOUT checking it against auth.uid() or
--       public.auth_company_id()?
--
--   If yes, fix it -- preferably by dropping the parameter and reading
--   auth.uid()/auth_company_id() internally, since the call sites almost always
--   pass exactly that; otherwise by adding the tenant predicate; otherwise by
--   revoking EXECUTE from anon AND authenticated BY NAME (`revoke ... from
--   public` does NOT remove Supabase's direct grants to those roles).
--   If no, add it to EXPECTED below WITH the one-line reason, in the same
--   commit as the function.
--
--   Do not add an entry to silence the failure. The list is a record of
--   reviews, not a suppression file.
--
-- NOT COVERED (know the blind spots)
--   * Whether a body is actually correct. This checks reachability and shape,
--     never behaviour. supabase/tests/role_fence.sql and tenant_isolation.sql
--     are where behaviour is asserted.
--   * SECURITY DEFINER functions in other schemas, and ones reachable only via
--     service_role -- deliberately: service_role callers are edge functions,
--     which are fenced by _shared/tenant.ts requireTenant instead.
--   * Functions reached through a VIEW or an RLS policy rather than a direct
--     grant. If a policy ever starts calling one of these, that is a much
--     bigger deal and belongs in role_fence.sql.
-- ============================================================================

\set ON_ERROR_STOP on

-- The reviewed surface, as of 2026-08-31 (audit blocker 4).
-- reachable_by is the WIDEST role that may execute it.
create temp view _definer_expected(sig, reachable_by, why) as
values
  -- ---- anon-reachable. Each one must be justified as PUBLIC BY DESIGN. ----
  ('resolve_short_link(p_token text)', 'anon,authenticated',
   'Bearer-token lookup. The argument is not an identity: send-autopay-link mints a crypto-random token, this matches it exactly and never enumerates. Anon is the point -- SMS recipients are not logged in.'),

  -- ---- authenticated-only. ----
  ('acquire_route_edit_lock(_agent uuid, _day integer)', 'authenticated',
   'Fenced on auth_company_id(); locked_by stamped from auth.uid(). The _user parameter was removed 2026-08-31.'),
  ('assign_route_day_tech(_day integer, _new_agent uuid, _assignment_ids uuid[])', 'authenticated',
   'owner/dispatcher gate; _new_agent verified to be in auth_company_id(); every write carries company_id.'),
  ('check_route_stop_drops()', 'authenticated',
   'owner/dispatcher gate; scoped to auth_company_id() throughout. Was platform-wide until 2026-08-31.'),
  ('clear_my_must_change_password()', 'authenticated',
   'No arguments; clears must_change_password only for auth.uid() within auth_company_id().'),
  ('clear_route_stops(_agent uuid, _day integer, _ids uuid[])', 'authenticated',
   'owner/dispatcher gate; _ids matched only within company_id = auth_company_id().'),
  ('company_pool_count(p_company uuid)', 'authenticated',
   'Raises insufficient_privilege when p_company differs from auth_company_id().'),
  ('get_assignable_staff()', 'authenticated',
   'No arguments; profiles filtered on company_id = auth_company_id().'),
  ('get_lead_comm_stats()', 'authenticated',
   'No arguments; every CTE joins auth_company_id().'),
  ('get_lead_last_contact()', 'authenticated',
   'No arguments; every CTE joins auth_company_id().'),
  ('get_own_agent_type(_user_id uuid)', 'authenticated',
   'Reads auth.uid(); _user_id is vestigial, defaults to null and raises 42501 if it names anyone else. Drop the parameter once no deployed bundle passes it.'),
  ('materialize_my_route_visits(_start date, _end date)', 'authenticated',
   'Arguments are dates, not ids; cadence read and visits written under company_id = auth_company_id(); range capped at 120 days.'),
  ('move_route_day(_agent uuid, _from_day integer, _to_day integer, _from_date date, _mode text, _dry_run boolean)', 'authenticated',
   'owner/dispatcher gate; every read and write predicated on auth_company_id().'),
  ('reassign_route_stops(_agent uuid, _day integer, _ids uuid[], _new_agent uuid)', 'authenticated',
   'owner/dispatcher gate; _new_agent verified to be in auth_company_id(); _ids matched within the tenant.'),
  ('rebuild_route_day(_agent uuid, _day integer, _start date, _end date, _dry_run boolean)', 'authenticated',
   'owner/dispatcher gate; every read and write predicated on auth_company_id().'),
  ('release_route_edit_lock(_agent uuid, _day integer)', 'authenticated',
   'Single DELETE predicated on company_id = auth_company_id().'),
  ('remove_location_from_route(_location_id uuid)', 'authenticated',
   'owner/dispatcher gate; returns 0 unless the property is in auth_company_id(). Reads properties directly, not the security_invoker locations view.'),
  ('reorder_route_stops(_agent uuid, _day integer, _ids uuid[], _boundary date)', 'authenticated',
   'owner/dispatcher gate; _ids matched within company_id = auth_company_id().'),
  ('route_sync_issues()', 'authenticated',
   'No arguments; owner/dispatcher gate in the WHERE clause; every join carries auth_company_id().'),
  ('run_route_trigger_regression_tests()', 'authenticated',
   'No arguments; read-only; every subquery predicated on auth_company_id().'),
  ('stamp_visit_location_gps(p_visit_id uuid, p_lat double precision, p_lng double precision)', 'authenticated',
   'Staff role gate (blocks read_only); visit and property both predicated on company_id = auth_company_id(), tech restricted to own agent_id.'),
  ('swap_route_day_techs(_agent_a uuid, _day_a integer, _agent_b uuid, _day_b integer)', 'authenticated',
   'owner/dispatcher gate; both agents verified to be in auth_company_id().'),
  ('sync_assignment_from_visits(_location_id uuid, _agent_id uuid, _day integer)', 'authenticated',
   'owner/dispatcher gate; property and technician both verified against auth_company_id() before any write.'),
  ('sync_visits_from_assignment(_location_id uuid)', 'authenticated',
   'owner/dispatcher gate; property verified against auth_company_id().'),
  ('unassign_route_day(_agent uuid, _day integer)', 'authenticated',
   'owner/dispatcher gate; assignments and visits selected under company_id = auth_company_id().'),
  ('workflow_pipeline_summary()', 'authenticated',
   'No arguments; every CTE joins the tenant CTE built from auth_company_id().');

create temp view _definer_actual(sig, reachable_by) as
select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
       case when has_function_privilege('anon', p.oid, 'EXECUTE')
            then 'anon,authenticated' else 'authenticated' end
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prosecdef
  and (has_function_privilege('anon', p.oid, 'EXECUTE')
    or has_function_privilege('authenticated', p.oid, 'EXECUTE'));

-- The inventory itself. Printed every run, whether or not anything failed:
-- the point of the file is that somebody sees this list.
\echo ''
\echo 'SECURITY DEFINER functions in public reachable by anon/authenticated:'
select a.sig,
       a.reachable_by,
       case
         when e.sig is null                      then '*** UNREVIEWED ***'
         when e.reachable_by <> a.reachable_by   then '*** WIDENED (was ' || e.reachable_by || ') ***'
         else 'reviewed'
       end as status
from _definer_actual a
left join _definer_expected e on e.sig = a.sig
order by a.reachable_by desc, a.sig;

-- Entries that no longer exist. Reported, not fatal: deleting a function or
-- revoking its grant is the good direction. Prune them from EXPECTED.
select e.sig as stale_allowlist_entry
from _definer_expected e
left join _definer_actual a on a.sig = e.sig
where a.sig is null;

do $$
declare
  v_new     text;
  v_widened text;
  v_stale   int;
  v_msg     text := '';
begin
  select string_agg(a.sig, e'\n    ' order by a.sig) into v_new
  from _definer_actual a
  left join _definer_expected e on e.sig = a.sig
  where e.sig is null;

  select string_agg(a.sig || ' (was ' || e.reachable_by || ', now ' || a.reachable_by || ')',
                    e'\n    ' order by a.sig) into v_widened
  from _definer_actual a
  join _definer_expected e on e.sig = a.sig
  where e.reachable_by <> a.reachable_by;

  select count(*) into v_stale
  from _definer_expected e
  left join _definer_actual a on a.sig = e.sig
  where a.sig is null;

  if v_stale > 0 then
    raise notice 'DEFINER SURFACE: % allow-list entry(ies) no longer exist; prune them.', v_stale;
  end if;

  if v_new is not null then
    v_msg := v_msg || e'\n  NEW or CHANGED SIGNATURE, never reviewed:\n    ' || v_new;
  end if;
  if v_widened is not null then
    v_msg := v_msg || e'\n  WIDENED to anon:\n    ' || v_widened;
  end if;

  if v_msg <> '' then
    v_msg := v_msg
      || e'\n\n  Read each body and answer: does it take a user_id / company_id / entity'
      || e'\n  id from the caller and use it WITHOUT checking it against auth.uid() or'
      || e'\n  public.auth_company_id()?'
      || e'\n\n  If yes, fix it: drop the parameter and read auth.uid()/auth_company_id()'
      || e'\n  internally; or add the tenant predicate; or revoke EXECUTE from anon AND'
      || e'\n  authenticated BY NAME (revoking from public does NOT remove Supabase''s'
      || e'\n  direct grants to those roles).'
      || e'\n\n  If no, add it to EXPECTED in supabase/tests/definer_surface.sql with the'
      || e'\n  reason, in the same commit as the function.';
    raise exception 'DEFINER SURFACE CHANGED.%', v_msg;
  end if;

  raise notice 'DEFINER SURFACE: % function(s), all reviewed.',
    (select count(*) from _definer_actual);
end $$;

drop view _definer_expected;
drop view _definer_actual;
