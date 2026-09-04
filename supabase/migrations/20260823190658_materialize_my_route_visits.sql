-- ============================================================================
-- Tenant-scoped visit materialisation for a date range.
--
-- Schedule.tsx generated visits client-side, in a loop, and every one of its
-- three moving parts was wrong against this schema:
--   * visit_type: loc.visit_frequency || "weekly_maintenance"
--       -> 'weekly_maintenance' is not a member of visit_type
--          (recurring | one_off | callback). Every insert was rejected.
--   * onConflict: "agent_id,property_id,scheduled_date"
--       -> no such unique constraint exists. The real one is
--          visits_assignment_date_uk (company_id, route_assignment_id, scheduled_date).
--   * route_assignment_id was never set
--       -> any visit it did create would be orphaned from its route, which is
--          precisely what run_route_trigger_regression_tests flags, and what
--          rebuild_route_day would then delete as stale.
--
-- Generating schedule rows is server work anyway: it needs the cadence maths,
-- the tenant fence and the real conflict target. materialize_route_visits()
-- already does this but is cross-tenant by design (a cron sweep), so it is
-- service_role only. This is the caller-scoped equivalent for one date range.
--
-- Idempotent: re-running over the same range creates nothing new.
-- ============================================================================
create or replace function public.materialize_my_route_visits(_start date, _end date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_created int := 0;
begin
  if v_company is null then return 0; end if;
  if _start is null or _end is null or _end < _start then return 0; end if;
  -- Bounded so a bad date range cannot ask for a decade of rows.
  if (_end - _start) > 120 then
    raise exception 'Date range too large (max 120 days)' using errcode = '22023';
  end if;

  with cadence as (
    select ra.id, ra.company_id, ra.property_id, ra.agent_id, ra.day_of_week, ra.route_order, ra.end_date,
           (coalesce(ra.anchor_date, ra.created_at::date)
             + ((ra.day_of_week - extract(dow from coalesce(ra.anchor_date, ra.created_at::date))::int + 7) % 7)
           ) as anchor,
           case ra.visit_frequency::text
             when 'biweekly' then 14
             when 'monthly'  then 28
             else 7
           end as iv
      from public.route_assignments ra
     where ra.company_id = v_company
       and coalesce(ra.active, true) = true
       and ra.agent_id is not null
       and ra.day_of_week is not null
  ),
  dates as (
    select c.*, d::date as sched
      from cadence c,
           generate_series(_start, _end, interval '1 day') as d
     where extract(dow from d)::int = c.day_of_week
       and (d::date - c.anchor) >= 0
       and ((d::date - c.anchor) % c.iv) = 0
       and (c.end_date is null or d::date <= c.end_date)
  ),
  ins as (
    insert into public.visits
      (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
       visit_type, route_order, status)
    select company_id, id, property_id, agent_id, sched,
           'recurring'::visit_type, route_order, 'scheduled'::visit_status
      from dates
    on conflict (company_id, route_assignment_id, scheduled_date)
      where route_assignment_id is not null do nothing
    returning 1
  )
  select count(*) into v_created from ins;

  return v_created;
end;
$$;

revoke all on function public.materialize_my_route_visits(date, date) from public, anon, authenticated, service_role;
grant execute on function public.materialize_my_route_visits(date, date) to authenticated, service_role;

comment on function public.materialize_my_route_visits(date,date) is
  'Creates any missing scheduled visits for the caller''s tenant across a date range. Idempotent.';;
