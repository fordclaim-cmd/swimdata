-- BLOCKER 4 (pre-launch audit 2026-08-31):
-- SECURITY DEFINER functions in `public` that took a caller-supplied identity
-- and never checked it against the caller.
--
-- A SECURITY DEFINER function runs as its owner, so RLS and the tenant_all
-- policies do not apply inside it. That is the whole point of the shape -- and
-- it means the function itself is the only fence there is. Four of them took a
-- user_id / an actor id from the request body and used it verbatim. With the
-- project's LEGACY anon JWT still enabled (role=anon, exp ~2036), "any
-- authenticated caller" is a low bar, so each one is treated below as reachable
-- by a hostile stranger.
--
-- SWEEP, not a list. Re-run of the inventory over all 26 SECURITY DEFINER
-- functions in `public` holding an anon/authenticated EXECUTE grant. The
-- twenty-one route/reporting functions not touched here (assign_route_day_tech,
-- clear_route_stops, reassign_route_stops, reorder_route_stops, move_route_day,
-- rebuild_route_day, swap_route_day_techs, unassign_route_day,
-- release_route_edit_lock, remove_location_from_route,
-- sync_assignment_from_visits, sync_visits_from_assignment,
-- materialize_my_route_visits, company_pool_count, get_assignable_staff,
-- get_lead_comm_stats, get_lead_last_contact, route_sync_issues,
-- run_route_trigger_regression_tests, workflow_pipeline_summary, enqueue_email)
-- were each read in full: every one derives its tenant from
-- public.auth_company_id() and validates any id it is handed against it. They
-- are correct as they stand.
--
-- public.resolve_short_link(text) is anon-executable by design and stays that
-- way: its argument is not an identity, it is a
-- cryptographically random bearer token minted by send-autopay-link, matched
-- exactly and never enumerated. Naming a secret is how that function is meant
-- to be called.
--
-- NO RLS POLICY REFERENCES ANY FUNCTION CHANGED HERE. Checked before writing a
-- line of this: pg_policies has zero hits for has_role, get_own_agent_type,
-- acquire_route_edit_lock or check_route_stop_drops in either `qual` or
-- `with_check`, and no other stored function, view or trigger calls them
-- (pg_proc.prosrc and pg_get_viewdef searches both returned empty). The dozens
-- of `has_role(auth.uid(), ...)` policies visible in the tree live in
-- supabase/_legacy_schema_reference/, which describes the schema this project
-- replaced and is not deployed. Changing these four cannot take the app down
-- through a policy.


-- ---------------------------------------------------------------------------
-- 1. has_role(_user_id uuid, _role text) -- A BOOLEAN ORACLE OVER THE PLATFORM.
--
-- Reads public.profiles by a caller-supplied id with no tenant predicate and
-- returns whether that person holds a role. Any caller could walk uuids and
-- learn who the owners are, in any company on the platform. Roles are a
-- reconnaissance target: "who do I phish" is answered by exactly this call.
--
-- THE PARAMETER CANNOT BE DROPPED. The one real caller is
-- supabase/functions/bootstrap-verified-users/index.ts:29, and it calls through
-- the SERVICE ROLE client, where auth.uid() is NULL -- so a rewrite that read
-- auth.uid() internally would make that function return false forever and the
-- edge function would answer 403 to its own admin. A tenant predicate fails the
-- same way: auth_company_id() is NULL under service_role.
--
-- Asking "is THAT person an admin" is a legitimate question when the asker is
-- the server. It is never a legitimate question from a browser. So the fix is
-- the third branch: revoke EXECUTE by name and leave the body alone.
--
-- Nothing in src/ calls it. The only other textual hit,
-- eslint-rules/no-unchecked-supabase-error.test.mjs:371, is a fixture string
-- inside a lint-rule test and never reaches a database.
--
-- The body guard is defence in depth, the same shape 20260831160146 put on
-- enqueue_email: a future GRANT (or a replay of an older migration) must not be
-- enough on its own to reopen this. An empty role claim means there is no
-- PostgREST request context at all -- psql, cron, a trigger -- which already
-- required a real database credential to reach.
--
-- If the browser ever genuinely needs "am I an admin", the answer is a NEW
-- function public.has_role(_role text) that reads auth.uid() internally. Do not
-- re-grant this one.
create or replace function public.has_role(_user_id uuid, _role text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  );
begin
  if v_jwt_role <> '' and v_jwt_role <> 'service_role' then
    raise exception 'has_role(user_id, role) may only be called by the service role'
      using errcode = '42501';
  end if;

  return exists (
    select 1
    from public.profiles p
    where p.id = _user_id
      and case p.role
            when 'owner'      then 'admin'
            when 'dispatcher' then 'manager'
            when 'office'     then 'office'
            when 'tech'       then 'agent'
            when 'read_only'  then 'reporter'
          end = lower(btrim(_role))
  );
end;
$function$;

-- CREATE OR REPLACE preserves the existing ACL, so the revokes follow it.
-- `from public` alone does NOT remove Supabase's direct grants to anon and
-- authenticated -- that mistake has produced six findings in this repository --
-- so all three are named.
revoke execute on function public.has_role(uuid, text) from public;
revoke execute on function public.has_role(uuid, text) from anon;
revoke execute on function public.has_role(uuid, text) from authenticated;
grant  execute on function public.has_role(uuid, text) to service_role;

comment on function public.has_role(uuid, text) is
  'SERVICE ROLE ONLY. Answers a question about somebody else, so it must never be reachable from a browser: EXECUTE is revoked from anon and authenticated and the body refuses any PostgREST role but service_role. For "am I an admin", write a new has_role(_role text) that reads auth.uid().';


-- ---------------------------------------------------------------------------
-- 2. get_own_agent_type(_user_id uuid) -- TOOK AN ID IT SHOULD NEVER HAVE TAKEN.
--
-- Despite the name, "own" was only ever a convention: the function returned the
-- agent_type of whatever uuid it was handed, from any company. Its single
-- caller, src/pages/RequestDetail.tsx:102, already passes user.id -- i.e.
-- auth.uid() -- so the parameter never carried information the function could
-- not get for itself.
--
-- The parameter is kept but DEFANGED, and given a default so it can be dropped
-- from the call: the row is selected by auth.uid() and a non-self argument now
-- raises rather than answering. Both shapes work --
--   rpc('get_own_agent_type')                    -> new, preferred
--   rpc('get_own_agent_type', {_user_id: <self>}) -> the currently deployed bundle
-- which matters because the live www.onepolerapp.com bundle is built from an
-- earlier commit and cannot be redeployed by this migration. Dropping the
-- parameter outright would have broken the deployed Request detail page the
-- moment this ran. Delete the parameter once no shipped bundle passes it.
--
-- Adding a DEFAULT does not change the function's identity, so CREATE OR
-- REPLACE is legal here and the existing grants survive.
--
-- Raising, rather than returning null, on a non-self id is deliberate: this
-- value gates whether the viewer gets the full work-order edit form, and
-- RequestDetail already treats a thrown error as "not permitted". A silent null
-- is how a permission gate falls open.
create or replace function public.get_own_agent_type(_user_id uuid default null)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then
    return null;
  end if;
  if _user_id is not null and _user_id <> v_me then
    raise exception 'get_own_agent_type answers for the caller only'
      using errcode = '42501';
  end if;

  return (select p.agent_type from public.profiles p where p.id = v_me limit 1);
end;
$function$;

comment on function public.get_own_agent_type(uuid) is
  'Returns the CALLER''s agent_type, read from auth.uid(). The _user_id argument is vestigial, defaults to null, and raises 42501 if it names anyone else -- it exists only so the bundle deployed before 2026-08-31 keeps working. Drop it once nothing passes it.';


-- ---------------------------------------------------------------------------
-- 3. acquire_route_edit_lock(_agent, _day, _user) -- SPOOFABLE LOCK HOLDER.
--
-- The tenant fence on _agent was already right. _user was not: it was written
-- straight into route_edit_locks.locked_by as coalesce(_user, auth.uid()), so
-- any authenticated caller could take a lock on a route day and stamp somebody
-- else's name -- or a stranger's uuid -- on it. The dispatcher board reads
-- locked_by to say who is editing; that is a lock a colleague cannot find the
-- owner of, and blame that lands on the wrong person.
--
-- THE PARAMETER IS DROPPED, not defanged, because nothing calls this. Grepped
-- src/ and supabase/functions/: the only textual hits are the generated
-- src/integrations/supabase/types.ts and a COMMENT in
-- supabase/functions/apply-route-changes/index.ts:249 explaining that it takes
-- the lock on the route_edit_locks table directly rather than through this RPC.
-- No route, import, export or test refers to it. Dropping the three-argument
-- form is therefore safe, and leaves a two-argument signature symmetric with
-- the release_route_edit_lock(_agent, _day) that already exists.
drop function if exists public.acquire_route_edit_lock(uuid, integer, uuid);

create function public.acquire_route_edit_lock(_agent uuid, _day integer)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_me      uuid := auth.uid();
  v_ok      boolean := false;
begin
  if v_company is null or v_me is null then return false; end if;

  -- The tech must be in the caller's tenant.
  if not exists (
    select 1 from public.profiles p where p.id = _agent and p.company_id = v_company
  ) then
    return false;
  end if;

  delete from public.route_edit_locks
   where agent_id = _agent and day_of_week = _day
     and company_id = v_company
     and locked_at < now() - interval '30 seconds';

  -- locked_by is the caller. It is not the caller's to choose.
  insert into public.route_edit_locks (company_id, agent_id, day_of_week, locked_by)
  values (v_company, _agent, _day, v_me)
  on conflict (agent_id, day_of_week) do nothing;

  get diagnostics v_ok = row_count;
  return v_ok;
end;
$function$;

revoke execute on function public.acquire_route_edit_lock(uuid, integer) from public;
revoke execute on function public.acquire_route_edit_lock(uuid, integer) from anon;
grant  execute on function public.acquire_route_edit_lock(uuid, integer) to authenticated, service_role;

comment on function public.acquire_route_edit_lock(uuid, integer) is
  'Takes the route edit lock for (tech, weekday) inside the caller''s tenant. locked_by is stamped from auth.uid(); the caller does not get to name it. Replaces the three-argument form, which let any caller attribute a lock to somebody else.';


-- ---------------------------------------------------------------------------
-- 4. check_route_stop_drops() -- NO ARGUMENTS, AND NO FENCE EITHER.
--
-- The one the audit's list does not name, and the worst of the four. It takes
-- no parameters, so it looks harmless, but SECURITY DEFINER means it ran
-- outside RLS with no company predicate ANYWHERE in it:
--
--   * it read route_assignments for EVERY company on the platform and grouped
--     stop counts by (company, tech, day);
--   * it INSERTED alert rows into route_drop_alerts for every one of them;
--   * it INSERTED/updated route_stop_snapshots for every one of them;
--   * its "already alerted?" test correlated on (agent_id, day_of_week,
--     current_count) with NO company_id, so one tenant's open alert could
--     suppress a different tenant's -- a route silently collapsing in company B
--     because company A happened to have an unacknowledged alert with the same
--     shape.
--
-- Reachable from the browser at src/components/reports/RouteDropAlertsPanel.tsx:50
-- by any authenticated session, including a read_only one. No cron job calls it
-- (all six entries in cron.job were read; five are http_post to edge functions
-- and the sixth is prune_stripe_webhook_payloads), so there is no service-role
-- caller to preserve and the tenant fence costs nothing.
--
-- Now scoped to auth_company_id() throughout, and gated to owner/dispatcher --
-- the same gate its neighbours on the Route Health tab already carry
-- (route_sync_issues, remove_location_from_route, sync_visits_from_assignment),
-- so the panel's audience does not change.
create or replace function public.check_route_stop_drops()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  _alerts integer := 0;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Only owners and dispatchers can run the route drop check'
      using errcode = '42501';
  end if;
  if v_company is null then return 0; end if;

  with current_counts as (
    select ra.company_id, ra.agent_id, ra.day_of_week, count(*)::int as stop_count
    from public.route_assignments ra
    where ra.company_id = v_company
      and ra.agent_id is not null
      and coalesce(ra.active, true) = true
      and (ra.end_date is null or ra.end_date >= current_date)
    group by ra.company_id, ra.agent_id, ra.day_of_week
  ),
  baseline as (
    select distinct on (s.agent_id, s.day_of_week)
      s.company_id, s.agent_id, s.day_of_week, s.stop_count, s.snapshot_date
    from public.route_stop_snapshots s
    where s.company_id = v_company
      and s.snapshot_date < current_date
    order by s.agent_id, s.day_of_week, s.snapshot_date desc
  ),
  compared as (
    select b.company_id, b.agent_id, b.day_of_week,
           b.stop_count as previous_count,
           coalesce(c.stop_count, 0) as current_count,
           b.snapshot_date as baseline_date,
           b.stop_count - coalesce(c.stop_count, 0) as stops_lost
    from baseline b
    left join current_counts c
      on c.company_id = b.company_id
     and c.agent_id = b.agent_id
     and c.day_of_week = b.day_of_week
    where b.stop_count > 0
  ),
  flagged as (
    select *,
      round((stops_lost::numeric / previous_count) * 100, 1) as drop_pct,
      case when current_count = 0 then 'critical' else 'warning' end as severity
    from compared
    where current_count = 0
       or (stops_lost >= 3 and (stops_lost::numeric / previous_count) >= 0.25)
  ),
  inserted as (
    insert into public.route_drop_alerts
      (company_id, agent_id, day_of_week, previous_count, current_count, stops_lost, drop_pct, severity, baseline_date)
    select f.company_id, f.agent_id, f.day_of_week, f.previous_count, f.current_count,
           f.stops_lost, f.drop_pct, f.severity, f.baseline_date
    from flagged f
    where not exists (
      -- company_id added to the correlation. Without it an open alert in one
      -- tenant suppressed the identically-shaped alert in another.
      select 1 from public.route_drop_alerts a
      where a.company_id = f.company_id
        and a.agent_id = f.agent_id and a.day_of_week = f.day_of_week
        and a.acknowledged = false and a.current_count = f.current_count
    )
    returning 1
  )
  select count(*)::int into _alerts from inserted;

  insert into public.route_stop_snapshots (company_id, snapshot_date, agent_id, day_of_week, stop_count)
  select ra.company_id, current_date, ra.agent_id, ra.day_of_week, count(*)::int
  from public.route_assignments ra
  where ra.company_id = v_company
    and ra.agent_id is not null
    and coalesce(ra.active, true) = true
    and (ra.end_date is null or ra.end_date >= current_date)
  group by ra.company_id, ra.agent_id, ra.day_of_week
  on conflict (snapshot_date, agent_id, day_of_week)
  do update set stop_count = excluded.stop_count;

  return _alerts;
end;
$function$;

comment on function public.check_route_stop_drops() is
  'Compares each technician-day''s live stop count against yesterday''s snapshot and raises route_drop_alerts. Scoped to auth_company_id() and gated to owner/dispatcher: before 2026-08-31 it read and wrote route_assignments, route_drop_alerts and route_stop_snapshots for EVERY company on the platform, for any authenticated caller.';
