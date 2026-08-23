-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823183306 as "port_rpcs_09_lock_down_execute_grants".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- ============================================================================
-- Close the EXECUTE grants properly.
--
-- The earlier `REVOKE EXECUTE ... FROM anon` statements were no-ops. PostgreSQL
-- grants EXECUTE on every new function to PUBLIC by default, and anon inherits
-- through PUBLIC -- revoking the role's own (never-granted) privilege changes
-- nothing. The Supabase security advisor caught this: 28 SECURITY DEFINER
-- functions still reachable by anon.
--
-- The correct shape is REVOKE FROM PUBLIC first, then grant explicitly.
-- ============================================================================
do $$
declare
  fn record;
  -- Callable by a signed-in staff user.
  authed text[] := array[
    'acquire_route_edit_lock','release_route_edit_lock','assign_route_day_tech',
    'unassign_route_day','swap_route_day_techs','clear_route_stops','reorder_route_stops',
    'reassign_route_stops','remove_location_from_route','move_route_day','rebuild_route_day',
    'check_route_stop_drops','route_sync_issues','run_route_trigger_regression_tests',
    'sync_assignment_from_visits','sync_visits_from_assignment','get_assignable_staff',
    'get_lead_comm_stats','get_lead_last_contact','get_own_agent_type','has_role','enqueue_email'
  ];
  -- Backend only: cron sweeps and queue drains.
  svc_only text[] := array[
    'materialize_route_visits','read_email_batch','delete_email','move_to_dlq'
  ];
  -- Trigger functions. A trigger runs as the table owner regardless of EXECUTE,
  -- so nobody needs to be able to call these directly.
  trig_only text[] := array[
    'handle_new_user','enforce_pool_limit'
  ];
begin
  for fn in
    select p.oid, p.proname, p.oid::regprocedure::text as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any(authed || svc_only || trig_only)
  loop
    -- The grant that actually mattered.
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn.sig);

    if fn.proname = any(authed) then
      execute format('grant execute on function %s to authenticated, service_role', fn.sig);
    elsif fn.proname = any(svc_only) then
      execute format('grant execute on function %s to service_role', fn.sig);
    end if;
    -- trig_only: no grants at all.
  end loop;
end $$;

-- Verify: nothing in the set should be reachable by anon or PUBLIC any more.
select coalesce(string_agg(distinct p.proname, ', '), '(none)') as still_public_or_anon
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'acquire_route_edit_lock','release_route_edit_lock','assign_route_day_tech','unassign_route_day',
    'swap_route_day_techs','clear_route_stops','reorder_route_stops','reassign_route_stops',
    'remove_location_from_route','move_route_day','rebuild_route_day','check_route_stop_drops',
    'route_sync_issues','run_route_trigger_regression_tests','sync_assignment_from_visits',
    'sync_visits_from_assignment','get_assignable_staff','get_lead_comm_stats','get_lead_last_contact',
    'get_own_agent_type','has_role','enqueue_email','materialize_route_visits','read_email_batch',
    'delete_email','move_to_dlq','handle_new_user','enforce_pool_limit')
  and (has_function_privilege('anon', p.oid, 'EXECUTE')
       or has_function_privilege('public', p.oid, 'EXECUTE'));
