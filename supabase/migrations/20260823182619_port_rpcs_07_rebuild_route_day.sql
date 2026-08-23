-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182619 as "port_rpcs_07_rebuild_route_day".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 7 — rebuild_route_day. Same adaptation set as move_route_day:
-- role gate, tenant scope on every touch, property_id, no created_by/updated_by,
-- 'recurring' visit_type, current frequency vocabulary, real ON CONFLICT target.
create or replace function public.rebuild_route_day(
  _agent uuid, _day integer, _start date, _end date, _dry_run boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_start date := greatest(_start, current_date);
  v_active_stops int := 0;
  v_protected int := 0;
  v_stale int := 0;
  v_created int := 0;
  v_relinked int := 0;
  v_synced int := 0;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized to rebuild routes' using errcode='42501';
  end if;
  if v_company is null then
    raise exception 'No tenant on this session' using errcode='42501';
  end if;
  if _agent is null or _day is null or _start is null or _end is null then
    raise exception 'agent, day, start and end are required';
  end if;
  if _end < v_start then
    raise exception 'End date must be on or after today and on or after the start date';
  end if;
  if (_end - v_start) > 400 then
    raise exception 'Date range too large (max 400 days)';
  end if;
  if not exists (select 1 from public.profiles p where p.id=_agent and p.company_id=v_company) then
    raise exception 'Unknown technician' using errcode='42501';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_company::text||':'||_agent::text||':'||_day::text));

  select count(*) into v_active_stops
    from public.route_assignments ra
   where ra.company_id = v_company and ra.agent_id = _agent and ra.day_of_week = _day
     and coalesce(ra.active, true) = true
     and (ra.end_date is null or ra.end_date >= v_start);

  select count(*) into v_protected
    from public.visits v
   where v.company_id = v_company and v.agent_id = _agent
     and v.scheduled_date between v_start and _end
     and extract(dow from v.scheduled_date)::int = _day
     and v.status <> 'scheduled'::visit_status;

  with stale as (
    select v.id
      from public.visits v
      left join public.route_assignments ra on ra.id = v.route_assignment_id
     where v.company_id = v_company and v.agent_id = _agent
       and v.scheduled_date between v_start and _end
       and extract(dow from v.scheduled_date)::int = _day
       and v.status = 'scheduled'::visit_status
       and ( v.route_assignment_id is null or ra.id is null
             or coalesce(ra.active, true) = false
             or ra.agent_id is distinct from _agent
             or ra.day_of_week is distinct from _day
             or (ra.end_date is not null and ra.end_date < v.scheduled_date) )
       and not exists (
         select 1 from public.route_assignments r2
          where r2.company_id = v_company and r2.property_id = v.property_id
            and r2.agent_id = _agent and r2.day_of_week = _day
            and coalesce(r2.active, true) = true
            and (r2.end_date is null or r2.end_date >= v.scheduled_date))
  )
  select count(*) into v_stale from stale;

  if _dry_run then
    with cadence as (
      select ra.id, ra.property_id, ra.route_order, ra.end_date,
             (coalesce(ra.anchor_date, ra.created_at::date)
               + ((_day - extract(dow from coalesce(ra.anchor_date, ra.created_at::date))::int + 7) % 7)) as anchor,
             case ra.visit_frequency::text when 'biweekly' then 14 when 'monthly' then 28 else 7 end as iv
        from public.route_assignments ra
       where ra.company_id = v_company and ra.agent_id = _agent and ra.day_of_week = _day
         and coalesce(ra.active, true) = true
    ),
    d as (
      select c.*, g::date as sched
        from cadence c, generate_series(v_start, _end, interval '1 day') g
       where extract(dow from g)::int = _day
         and (g::date - c.anchor) >= 0
         and ((g::date - c.anchor) % c.iv) = 0
         and (c.end_date is null or g::date <= c.end_date)
    )
    select count(*) into v_created
      from d
     where not exists (
       select 1 from public.visits v
        where v.company_id = v_company and v.route_assignment_id = d.id and v.scheduled_date = d.sched);

    return jsonb_build_object(
      'dry_run', true, 'agent_id', _agent, 'day_of_week', _day,
      'start_date', v_start, 'end_date', _end,
      'active_stops', v_active_stops, 'protected_visits', v_protected,
      'stale_visits', v_stale, 'visits_to_create', v_created);
  end if;

  -- 1. remove stale scheduled visits
  with stale as (
    select v.id
      from public.visits v
      left join public.route_assignments ra on ra.id = v.route_assignment_id
     where v.company_id = v_company and v.agent_id = _agent
       and v.scheduled_date between v_start and _end
       and extract(dow from v.scheduled_date)::int = _day
       and v.status = 'scheduled'::visit_status
       and ( v.route_assignment_id is null or ra.id is null
             or coalesce(ra.active, true) = false
             or ra.agent_id is distinct from _agent
             or ra.day_of_week is distinct from _day
             or (ra.end_date is not null and ra.end_date < v.scheduled_date) )
       and not exists (
         select 1 from public.route_assignments r2
          where r2.company_id = v_company and r2.property_id = v.property_id
            and r2.agent_id = _agent and r2.day_of_week = _day
            and coalesce(r2.active, true) = true
            and (r2.end_date is null or r2.end_date >= v.scheduled_date))
  )
  delete from public.visits v using stale s where v.id = s.id;
  get diagnostics v_stale = row_count;

  -- 2. regenerate from cadence
  with cadence as (
    select ra.id, ra.property_id, ra.route_order, ra.end_date,
           (coalesce(ra.anchor_date, ra.created_at::date)
             + ((_day - extract(dow from coalesce(ra.anchor_date, ra.created_at::date))::int + 7) % 7)) as anchor,
           case ra.visit_frequency::text when 'biweekly' then 14 when 'monthly' then 28 else 7 end as iv
      from public.route_assignments ra
     where ra.company_id = v_company and ra.agent_id = _agent and ra.day_of_week = _day
       and coalesce(ra.active, true) = true
  ),
  d as (
    select c.*, g::date as sched
      from cadence c, generate_series(v_start, _end, interval '1 day') g
     where extract(dow from g)::int = _day
       and (g::date - c.anchor) >= 0
       and ((g::date - c.anchor) % c.iv) = 0
       and (c.end_date is null or g::date <= c.end_date)
  ),
  ins as (
    insert into public.visits
      (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
       visit_type, route_order, status)
    select v_company, d.id, d.property_id, _agent, d.sched,
           'recurring'::visit_type, d.route_order, 'scheduled'::visit_status
      from d
    on conflict (company_id, route_assignment_id, scheduled_date)
      where route_assignment_id is not null do nothing
    returning 1
  )
  select count(*) into v_created from ins;

  -- 3. relink orphaned scheduled visits to their live assignment
  with links as (
    select v.id as visit_id, r2.id as ra_id, r2.route_order
      from public.visits v
      join public.route_assignments r2
        on r2.company_id = v_company and r2.property_id = v.property_id
       and r2.agent_id = _agent and r2.day_of_week = _day
       and coalesce(r2.active, true) = true
       and (r2.end_date is null or r2.end_date >= v.scheduled_date)
     where v.company_id = v_company and v.agent_id = _agent
       and v.scheduled_date between v_start and _end
       and extract(dow from v.scheduled_date)::int = _day
       and v.status = 'scheduled'::visit_status
       and (v.route_assignment_id is null or v.route_assignment_id is distinct from r2.id)
       and not exists (
         select 1 from public.visits v2
          where v2.company_id = v_company and v2.route_assignment_id = r2.id
            and v2.scheduled_date = v.scheduled_date and v2.id <> v.id)
  )
  update public.visits v
     set route_assignment_id = l.ra_id, route_order = l.route_order
    from links l where v.id = l.visit_id;
  get diagnostics v_relinked = row_count;

  -- 4. sync stop order from assignments
  update public.visits v
     set route_order = ra.route_order
    from public.route_assignments ra
   where ra.id = v.route_assignment_id
     and ra.company_id = v_company and v.company_id = v_company
     and v.agent_id = _agent
     and v.scheduled_date between v_start and _end
     and extract(dow from v.scheduled_date)::int = _day
     and v.status = 'scheduled'::visit_status
     and v.route_order is distinct from ra.route_order;
  get diagnostics v_synced = row_count;

  return jsonb_build_object(
    'dry_run', false, 'agent_id', _agent, 'day_of_week', _day,
    'start_date', v_start, 'end_date', _end,
    'active_stops', v_active_stops, 'protected_visits', v_protected,
    'stale_visits_removed', v_stale, 'visits_created', v_created,
    'visits_relinked', v_relinked, 'orders_synced', v_synced);
end;
$$;

revoke execute on function public.rebuild_route_day(uuid,integer,date,date,boolean) from anon;
grant  execute on function public.rebuild_route_day(uuid,integer,date,date,boolean) to authenticated, service_role;
