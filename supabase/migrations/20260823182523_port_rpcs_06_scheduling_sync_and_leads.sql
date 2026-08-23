-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182523 as "port_rpcs_06_scheduling_sync_and_leads".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 6/6 — scheduling authority, route sync repair, drop alerts, leads.

-- --------------------------------------------------------------- prerequisites
alter table public.route_change_log
  add column if not exists assignment_id uuid references public.route_assignments(id) on delete set null;

create table if not exists public.route_stop_snapshots (
  id            uuid primary key default gen_random_uuid(),
  snapshot_date date not null default current_date,
  agent_id      uuid references public.profiles(id) on delete cascade,
  day_of_week   smallint check (day_of_week between 0 and 6),
  stop_count    integer not null default 0
);
do $$ begin
  if not exists (select 1 from pg_constraint where conname='route_stop_snapshots_key') then
    alter table public.route_stop_snapshots
      add constraint route_stop_snapshots_key unique (snapshot_date, agent_id, day_of_week);
  end if;
end $$;
select public.tenantize('route_stop_snapshots', true);

-- Last 10 digits: the comparison key for matching a caller to a customer.
create or replace function public.norm_phone(_p text)
returns text
language sql
immutable
set search_path = public
as $$ select nullif(right(regexp_replace(coalesce(_p,''), '[^0-9]', '', 'g'), 10), '') $$;
grant execute on function public.norm_phone(text) to authenticated, service_role;

-- ------------------------------------------------- materialize_route_visits
-- The server scheduling authority: turns route cadence into concrete visits.
-- Cross-tenant BY DESIGN (a cron job materialises for every company), so it is
-- service_role only and never granted to authenticated.
--   * created_by/updated_by dropped (route_assignments and visits have neither)
--   * visit_frequency was cast to visit_type; these are recurring route visits
--   * legacy biweekly_maintenance/triweekly_maintenance -> biweekly/monthly
create or replace function public.materialize_route_visits(days_ahead integer default 14)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare inserted_count int := 0;
begin
  with cadence as (
    select ra.id, ra.company_id, ra.property_id, ra.agent_id, ra.day_of_week,
           ra.route_order, ra.end_date,
           (coalesce(ra.anchor_date, ra.created_at::date)
             + ((ra.day_of_week - extract(dow from coalesce(ra.anchor_date, ra.created_at::date))::int + 7) % 7)
           ) as anchor,
           case ra.visit_frequency::text
             when 'biweekly' then 14
             when 'monthly'  then 28
             else 7
           end as iv
      from public.route_assignments ra
     where coalesce(ra.active, true) = true
       and ra.agent_id is not null
       and ra.day_of_week is not null
  ),
  dates as (
    select c.*, d::date as sched
      from cadence c,
           generate_series(current_date, current_date + days_ahead, interval '1 day') as d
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
  select count(*) into inserted_count from ins;
  return inserted_count;
end;
$function$;

-- ---------------------------------------------------- check_route_stop_drops
-- Also cross-tenant by design (a scheduled sweep), so service_role only.
create or replace function public.check_route_stop_drops()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare _alerts integer := 0;
begin
  with current_counts as (
    select ra.company_id, ra.agent_id, ra.day_of_week, count(*)::int as stop_count
    from public.route_assignments ra
    where ra.agent_id is not null
      and coalesce(ra.active, true) = true
      and (ra.end_date is null or ra.end_date >= current_date)
    group by ra.company_id, ra.agent_id, ra.day_of_week
  ),
  baseline as (
    select distinct on (s.agent_id, s.day_of_week)
      s.company_id, s.agent_id, s.day_of_week, s.stop_count, s.snapshot_date
    from public.route_stop_snapshots s
    where s.snapshot_date < current_date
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
      on c.agent_id = b.agent_id and c.day_of_week = b.day_of_week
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
      select 1 from public.route_drop_alerts a
      where a.agent_id = f.agent_id and a.day_of_week = f.day_of_week
        and a.acknowledged = false and a.current_count = f.current_count
    )
    returning 1
  )
  select count(*)::int into _alerts from inserted;

  insert into public.route_stop_snapshots (company_id, snapshot_date, agent_id, day_of_week, stop_count)
  select ra.company_id, current_date, ra.agent_id, ra.day_of_week, count(*)::int
  from public.route_assignments ra
  where ra.agent_id is not null
    and coalesce(ra.active, true) = true
    and (ra.end_date is null or ra.end_date >= current_date)
  group by ra.company_id, ra.agent_id, ra.day_of_week
  on conflict (snapshot_date, agent_id, day_of_week)
  do update set stop_count = excluded.stop_count;

  return _alerts;
end;
$$;

-- ------------------------------------------------ sync_visits_from_assignment
create or replace function public.sync_visits_from_assignment(_location_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_ra record; v_updated int := 0; v_label text;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Only owners and dispatchers can repair routes' using errcode='42501';
  end if;
  if v_company is null then return 0; end if;

  select coalesce(nullif(btrim(p.nickname),''), p.line1) into v_label
    from public.properties p where p.id=_location_id and p.company_id=v_company;
  if v_label is null then
    raise exception 'Unknown property' using errcode='42501';
  end if;

  select * into v_ra
    from public.route_assignments
   where property_id = _location_id and company_id = v_company and active
   order by updated_at desc, created_at desc
   limit 1;

  if v_ra.id is null then
    raise exception 'This pool has no active route assignment to sync from';
  end if;

  update public.visits
     set agent_id = v_ra.agent_id,
         route_assignment_id = v_ra.id
   where property_id = _location_id
     and company_id = v_company
     and scheduled_date >= current_date
     and status = 'scheduled'::visit_status
     and (agent_id is distinct from v_ra.agent_id or route_assignment_id is distinct from v_ra.id);
  get diagnostics v_updated = row_count;

  insert into public.route_change_log
    (company_id, assignment_id, property_id, location_label, action, source, agent_id,
     day_of_week, actor_id, details)
  values
    (v_company, v_ra.id, _location_id, v_label, 'visits_synced_from_route', 'route_sync_repair',
     v_ra.agent_id, v_ra.day_of_week, auth.uid(), jsonb_build_object('visits_updated', v_updated));

  return v_updated;
end;
$$;

-- ------------------------------------------------ sync_assignment_from_visits
create or replace function public.sync_assignment_from_visits(_location_id uuid, _agent_id uuid, _day integer)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_ra_id uuid; v_prev_agent uuid; v_prev_day int; v_order int; v_label text;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Only owners and dispatchers can repair routes' using errcode='42501';
  end if;
  if v_company is null then return null; end if;

  select coalesce(nullif(btrim(p.nickname),''), p.line1) into v_label
    from public.properties p where p.id=_location_id and p.company_id=v_company;
  if v_label is null then
    raise exception 'Unknown property' using errcode='42501';
  end if;
  if _agent_id is not null and not exists (
       select 1 from public.profiles pr where pr.id=_agent_id and pr.company_id=v_company) then
    raise exception 'Unknown technician' using errcode='42501';
  end if;

  select id, agent_id, day_of_week into v_ra_id, v_prev_agent, v_prev_day
    from public.route_assignments
   where property_id = _location_id and company_id = v_company and active
   order by updated_at desc, created_at desc limit 1;

  if v_ra_id is null then
    select coalesce(max(route_order), -1) + 1 into v_order
      from public.route_assignments
     where company_id = v_company
       and agent_id is not distinct from _agent_id and day_of_week = _day and active;

    insert into public.route_assignments
      (company_id, property_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date)
    values (v_company, _location_id, _agent_id, _day, 'weekly'::visit_frequency,
            coalesce(v_order, 0), true, current_date)
    returning id into v_ra_id;
  else
    update public.route_assignments
       set agent_id = _agent_id, day_of_week = _day, updated_at = now()
     where id = v_ra_id and company_id = v_company;
  end if;

  update public.visits
     set route_assignment_id = v_ra_id
   where property_id = _location_id
     and company_id = v_company
     and agent_id = _agent_id
     and scheduled_date >= current_date - 7
     and status <> 'cancelled'::visit_status;

  insert into public.route_change_log
    (company_id, assignment_id, property_id, location_label, action, source, agent_id,
     previous_agent_id, day_of_week, previous_day_of_week, actor_id, details)
  values
    (v_company, v_ra_id, _location_id, v_label, 'route_synced_from_visits', 'route_sync_repair',
     _agent_id, v_prev_agent, _day, v_prev_day, auth.uid(), '{}'::jsonb);

  return v_ra_id;
end;
$$;

-- ------------------------------------------------------------------- leads
-- Both rewritten around a tenant predicate. The originals guarded with
-- `WHERE auth.uid() IS NOT NULL`, which proves someone is logged in but says
-- nothing about WHICH company's comms they may read -- and being SECURITY
-- DEFINER, they returned every tenant's call and message history.
create or replace function public.get_lead_last_contact()
returns table(customer_id uuid, last_contacted_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  with co as (select public.auth_company_id() as id),
  targets as (
    select c.id, public.norm_phone(c.phone) as np
    from public.customers c, co
    where c.company_id = co.id
    union
    select cx.customer_id, public.norm_phone(cx.phone)
    from public.customer_contacts cx, co
    where cx.company_id = co.id and cx.customer_id is not null
  ),
  events as (
    select cc.customer_id,
           coalesce(cc.customer_phone_normalized, public.norm_phone(cc.from_number),
                    public.norm_phone(cc.to_numbers[1])) as np,
           greatest(coalesce(cc.completed_at, cc.created_at), cc.created_at) as ts
    from public.comm_calls cc, co where cc.company_id = co.id
    union all
    select cm.customer_id,
           coalesce(cm.customer_phone_normalized, public.norm_phone(cm.from_number),
                    public.norm_phone(cm.to_numbers[1])),
           cm.created_at
    from public.comm_messages cm, co where cm.company_id = co.id
  )
  select t.id, max(e.ts)
  from targets t
  join events e
    on e.customer_id = t.id
    or (t.np is not null and e.np = t.np)
  where t.id is not null
  group by t.id;
$$;

create or replace function public.get_lead_comm_stats()
returns table(customer_id uuid, outbound_calls integer, outbound_texts integer,
              outbound_total integer, last_outbound_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  with co as (select public.auth_company_id() as id),
  targets as (
    select c.id, public.norm_phone(c.phone) as np
    from public.customers c, co where c.company_id = co.id
    union
    select cx.customer_id, public.norm_phone(cx.phone)
    from public.customer_contacts cx, co
    where cx.company_id = co.id and cx.customer_id is not null
  ),
  ev as (
    select cc.customer_id, 'call'::text as kind,
           coalesce(cc.customer_phone_normalized, public.norm_phone(cc.to_numbers[1])) as np,
           greatest(coalesce(cc.completed_at, cc.created_at), cc.created_at) as ts
    from public.comm_calls cc, co
    where cc.company_id = co.id and cc.direction = 'outbound'::comm_direction
    union all
    select cm.customer_id, 'text',
           coalesce(cm.customer_phone_normalized, public.norm_phone(cm.to_numbers[1])),
           cm.created_at
    from public.comm_messages cm, co
    where cm.company_id = co.id and cm.direction = 'outbound'::comm_direction
  ),
  m as (
    select t.id, e.kind, e.ts
    from targets t
    join ev e on e.customer_id = t.id or (t.np is not null and e.np = t.np)
    where t.id is not null
  )
  select m.id,
         count(*) filter (where m.kind='call')::int,
         count(*) filter (where m.kind='text')::int,
         count(*)::int,
         max(m.ts)
  from m group by m.id;
$$;

revoke execute on function public.materialize_route_visits(integer)          from anon, authenticated;
revoke execute on function public.check_route_stop_drops()                    from anon;
revoke execute on function public.sync_visits_from_assignment(uuid)           from anon;
revoke execute on function public.sync_assignment_from_visits(uuid,uuid,integer) from anon;
revoke execute on function public.get_lead_last_contact()                     from anon;
revoke execute on function public.get_lead_comm_stats()                       from anon;
grant execute on function public.materialize_route_visits(integer)            to service_role;
grant execute on function public.check_route_stop_drops()                     to authenticated, service_role;
grant execute on function public.sync_visits_from_assignment(uuid)            to authenticated, service_role;
grant execute on function public.sync_assignment_from_visits(uuid,uuid,integer) to authenticated, service_role;
grant execute on function public.get_lead_last_contact()                      to authenticated, service_role;
grant execute on function public.get_lead_comm_stats()                        to authenticated, service_role;
