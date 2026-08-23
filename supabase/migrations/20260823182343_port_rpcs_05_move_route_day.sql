-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182343 as "port_rpcs_05_move_route_day".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 5/6 — move_route_day.
--
-- Adaptations beyond the usual role-gate + tenant scope:
--   * location_id -> property_id throughout.
--   * The original also did `UPDATE public.locations SET day_of_week = _to_day`.
--     That is now impossible AND unnecessary: day_of_week lives on
--     route_assignments in the normalized schema, and the `locations` compat
--     view derives it from there by LATERAL join. Updating route_assignments
--     (which this does) IS the update. Block removed.
--   * Frequency vocabulary changed. Legacy 'biweekly_maintenance' /
--     'triweekly_maintenance' are gone; visit_frequency is now
--     weekly|twice_weekly|biweekly|monthly|custom.
--     NOTE a real fidelity limit: twice_weekly cannot be expressed as one
--     interval, so it generates weekly here and the second weekly visit is not
--     recreated by this function. Flagged rather than silently wrong.
--   * The original cast the frequency to visit_type (`visit_frequency::visit_type`),
--     which only ever worked because the two legacy enums shared labels. These
--     are recurring route visits, so visit_type is 'recurring'.
--   * created_by / updated_by dropped — visits has neither column.
--   * ON CONFLICT targets the real partial unique index
--     visits_assignment_date_uk (company_id, route_assignment_id, scheduled_date).

create or replace function public.move_route_day(
  _agent uuid,
  _from_day integer,
  _to_day integer,
  _from_date date,
  _mode text default 'permanent',
  _dry_run boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_target_date date;
  v_delta int;
  v_stops int := 0;
  v_visits_moved int := 0;
  v_visits_created int := 0;
  v_visits_removed int := 0;
  v_conflicts int := 0;
  v_protected int := 0;
  v_base_order int := 0;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized to move routes' using errcode = '42501';
  end if;
  if v_company is null then
    raise exception 'No tenant on this session' using errcode = '42501';
  end if;
  if _agent is null or _from_day is null or _to_day is null or _from_date is null then
    raise exception 'agent, from day, to day and start date are required';
  end if;
  if _from_day = _to_day then
    raise exception 'Source and target day must be different';
  end if;
  if _mode not in ('once','permanent') then
    raise exception 'mode must be once or permanent';
  end if;
  if extract(dow from _from_date)::int <> _from_day then
    raise exception 'Start date does not fall on the source weekday';
  end if;
  if _from_date < current_date then
    raise exception 'Cannot move stops in the past';
  end if;
  if not exists (select 1 from public.profiles p where p.id=_agent and p.company_id=v_company) then
    raise exception 'Unknown technician' using errcode = '42501';
  end if;

  v_delta := _to_day - _from_day;
  v_target_date := _from_date + v_delta;
  if v_target_date < current_date then
    v_target_date := v_target_date + 7;
  end if;

  perform pg_advisory_xact_lock(hashtext(v_company::text||':'||_agent::text||':'||least(_from_day,_to_day)::text));
  perform pg_advisory_xact_lock(hashtext(v_company::text||':'||_agent::text||':'||greatest(_from_day,_to_day)::text));

  select coalesce(max(ra.route_order), 0) into v_base_order
    from public.route_assignments ra
   where ra.company_id = v_company
     and ra.agent_id = _agent
     and ra.day_of_week = _to_day
     and coalesce(ra.active, true) = true
     and (ra.end_date is null or ra.end_date >= _from_date);

  -- Completed / skipped work on the source date is never touched.
  select count(*) into v_protected
    from public.visits v
   where v.company_id = v_company
     and v.agent_id = _agent
     and v.scheduled_date = _from_date
     and v.status <> 'scheduled'::visit_status;

  if _mode = 'once' then
    select count(*) into v_visits_moved
      from public.visits v
     where v.company_id = v_company and v.agent_id = _agent
       and v.scheduled_date = _from_date and v.status = 'scheduled'::visit_status
       and not exists (
         select 1 from public.visits x
          where x.company_id = v_company and x.agent_id = _agent
            and x.property_id = v.property_id and x.scheduled_date = v_target_date);

    select count(*) into v_conflicts
      from public.visits v
     where v.company_id = v_company and v.agent_id = _agent
       and v.scheduled_date = _from_date and v.status = 'scheduled'::visit_status
       and exists (
         select 1 from public.visits x
          where x.company_id = v_company and x.agent_id = _agent
            and x.property_id = v.property_id and x.scheduled_date = v_target_date);

    if not _dry_run then
      with movable as (
        select v.id, row_number() over (order by v.route_order nulls last, v.id) as rn
          from public.visits v
         where v.company_id = v_company and v.agent_id = _agent
           and v.scheduled_date = _from_date and v.status = 'scheduled'::visit_status
           and not exists (
             select 1 from public.visits x
              where x.company_id = v_company and x.agent_id = _agent
                and x.property_id = v.property_id and x.scheduled_date = v_target_date)
      )
      update public.visits v
         set scheduled_date = v_target_date,
             route_order = (select coalesce(max(v2.route_order),0)
                              from public.visits v2
                             where v2.company_id = v_company
                               and v2.agent_id = _agent
                               and v2.scheduled_date = v_target_date) + m.rn
        from movable m
       where v.id = m.id and v.company_id = v_company;
    end if;

    return jsonb_build_object(
      'dry_run', _dry_run, 'mode', 'once',
      'from_date', _from_date, 'target_date', v_target_date,
      'visits_moved', v_visits_moved, 'conflicts', v_conflicts,
      'protected_visits', v_protected);
  end if;

  -- ---------- permanent ----------
  create temp table _mv (id uuid, property_id uuid, freq text, iv int, rn int) on commit drop;

  insert into _mv (id, property_id, freq, iv, rn)
  select ra.id, ra.property_id, ra.visit_frequency::text,
         case ra.visit_frequency::text
           when 'biweekly' then 14
           when 'monthly'  then 28
           else 7                      -- weekly, twice_weekly, custom
         end,
         row_number() over (order by ra.route_order nulls last, ra.id)
    from public.route_assignments ra
   where ra.company_id = v_company
     and ra.agent_id = _agent
     and ra.day_of_week = _from_day
     and coalesce(ra.active, true) = true
     and (ra.end_date is null or ra.end_date >= _from_date);

  select count(*) into v_stops from _mv;

  select count(*) into v_visits_removed
    from public.visits v
   where v.company_id = v_company
     and v.status = 'scheduled'::visit_status
     and v.scheduled_date >= _from_date
     and v.route_assignment_id in (select id from _mv);

  if _dry_run then
    return jsonb_build_object(
      'dry_run', true, 'mode', 'permanent',
      'from_date', _from_date, 'target_date', v_target_date,
      'stops', v_stops, 'existing_target_stops', v_base_order,
      'future_visits_rescheduled', v_visits_removed,
      'protected_visits', v_protected);
  end if;

  delete from public.visits v
   where v.company_id = v_company
     and v.status = 'scheduled'::visit_status
     and v.scheduled_date >= _from_date
     and v.route_assignment_id in (select id from _mv);

  update public.route_assignments ra
     set day_of_week = _to_day,
         anchor_date = v_target_date,
         route_order = v_base_order + m.rn,
         updated_at = now()
    from _mv m
   where ra.id = m.id and ra.company_id = v_company;

  with gen as (
    select m.id, m.property_id, v_base_order + m.rn as ord,
           (v_target_date + (g * m.iv))::date as sched
      from _mv m cross join generate_series(0, 51) g
  ),
  eligible as (
    select gen.* from gen
      join public.route_assignments ra on ra.id = gen.id and ra.company_id = v_company
     where (ra.end_date is null or gen.sched <= ra.end_date)
       and gen.sched <= current_date + 400
       and not exists (
         select 1 from public.visits x
          where x.company_id = v_company and x.agent_id = _agent
            and x.property_id = gen.property_id and x.scheduled_date = gen.sched)
  ),
  ins as (
    insert into public.visits
      (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
       visit_type, route_order, status)
    select v_company, id, property_id, _agent, sched,
           'recurring'::visit_type, ord, 'scheduled'::visit_status
      from eligible
    on conflict (company_id, route_assignment_id, scheduled_date)
      where route_assignment_id is not null do nothing
    returning 1
  )
  select count(*) into v_visits_created from ins;

  return jsonb_build_object(
    'dry_run', false, 'mode', 'permanent',
    'from_date', _from_date, 'target_date', v_target_date,
    'stops', v_stops, 'existing_target_stops', v_base_order,
    'visits_removed', v_visits_removed, 'visits_created', v_visits_created,
    'protected_visits', v_protected);
end;
$$;

revoke execute on function public.move_route_day(uuid,integer,integer,date,text,boolean) from anon;
grant  execute on function public.move_route_day(uuid,integer,integer,date,text,boolean) to authenticated, service_role;
