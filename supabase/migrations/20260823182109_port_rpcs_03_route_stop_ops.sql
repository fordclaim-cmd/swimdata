-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182109 as "port_rpcs_03_route_stop_ops".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 3/6 — route stop operations (reorder / clear / reassign / remove).
--
-- Adaptations applied to every function below:
--   * role gate  has_role(auth.uid(),'admin'|'manager'::app_role)
--             -> has_company_role(array['owner','dispatcher'])
--   * TENANT SCOPE: company_id predicate on every route_assignments and visits
--     touch. These are SECURITY DEFINER, so without it a dispatcher could pass
--     another company's assignment ids and mutate their routes.
--   * `updated_by` dropped: neither route_assignments nor visits has it.
--   * location_id -> property_id.

-- route_change_log gained the two columns the repair panel and
-- remove_location_from_route both write.
alter table public.route_change_log
  add column if not exists location_label text,
  add column if not exists details        jsonb;

-- ---------------------------------------------------------------------------
create or replace function public.reorder_route_stops(
  _agent uuid, _day integer, _ids uuid[], _boundary date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_from    date := coalesce(_boundary, current_date - 1);
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null or _agent is null or _day is null or _ids is null then return; end if;

  -- Serialize concurrent drags on the same tech/day. Released at commit.
  perform pg_advisory_xact_lock(hashtextextended(v_company::text || ':' || _agent::text || ':' || _day::text, 42));

  with ranked as (
    select id, ord::int as new_order
    from unnest(_ids) with ordinality as t(id, ord)
  ), ra as (
    update public.route_assignments a
       set route_order = r.new_order,
           updated_at  = now()
      from ranked r
     where a.id = r.id
       and a.company_id = v_company
       and a.agent_id = _agent
       and a.day_of_week = _day
       and coalesce(a.active, true) = true
       and a.route_order is distinct from r.new_order
    returning a.id
  )
  update public.visits v
     set route_order = r.new_order
    from ranked r
   where v.route_assignment_id = r.id
     and v.company_id = v_company
     and v.status = 'scheduled'::visit_status
     and v.scheduled_date > v_from
     and v.route_order is distinct from r.new_order;
end;
$$;

-- ---------------------------------------------------------------------------
create or replace function public.clear_route_stops(_agent uuid, _day integer, _ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_today   date := current_date;
  v_count   integer := 0;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null or _agent is null or _day is null
     or _ids is null or array_length(_ids,1) is null then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_company::text || ':' || _agent::text || ':' || _day::text, 42));

  with target as (
    select a.id
    from public.route_assignments a
    where a.id = any(_ids)
      and a.company_id = v_company
      and a.agent_id = _agent
      and a.day_of_week = _day
      and coalesce(a.active, true) = true
  ), del as (
    delete from public.visits v
    using target t
    where v.route_assignment_id = t.id
      and v.company_id = v_company
      and v.status = 'scheduled'::visit_status
      and v.scheduled_date >= v_today
    returning 1
  ), upd as (
    update public.route_assignments a
       set active = false,
           end_date = v_today,
           updated_at = now()
      from target t
     where a.id = t.id
    returning a.id
  )
  select count(*) into v_count from upd;

  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
create or replace function public.reassign_route_stops(_agent uuid, _day integer, _ids uuid[], _new_agent uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_today   date := current_date;
  v_base    integer;
  v_count   integer := 0;
  v_lo bigint; v_hi bigint;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null or _agent is null or _day is null or _new_agent is null
     or _ids is null or array_length(_ids,1) is null or _agent = _new_agent then
    return 0;
  end if;

  -- The destination tech must be in the caller's tenant, or this becomes a way
  -- to hand a company's stops to an outsider.
  if not exists (
    select 1 from public.profiles p where p.id = _new_agent and p.company_id = v_company
  ) then
    raise exception 'Unknown technician' using errcode = '42501';
  end if;

  -- Lock both tech/day slots in a stable order to avoid deadlocks.
  v_lo := least(hashtextextended(v_company::text||':'||_agent::text||':'||_day::text, 42),
                hashtextextended(v_company::text||':'||_new_agent::text||':'||_day::text, 42));
  v_hi := greatest(hashtextextended(v_company::text||':'||_agent::text||':'||_day::text, 42),
                   hashtextextended(v_company::text||':'||_new_agent::text||':'||_day::text, 42));
  perform pg_advisory_xact_lock(v_lo);
  perform pg_advisory_xact_lock(v_hi);

  select coalesce(max(route_order), 0) into v_base
  from public.route_assignments
  where company_id = v_company
    and agent_id = _new_agent
    and day_of_week = _day
    and coalesce(active, true) = true;

  with target as (
    select a.id,
           v_base + (row_number() over (order by coalesce(a.route_order, 9999), a.id))::int as new_order
    from public.route_assignments a
    where a.id = any(_ids)
      and a.company_id = v_company
      and a.agent_id = _agent
      and a.day_of_week = _day
      and coalesce(a.active, true) = true
  ), upd as (
    update public.route_assignments a
       set agent_id = _new_agent,
           route_order = t.new_order,
           updated_at = now()
      from target t
     where a.id = t.id
    returning a.id
  ), uv as (
    update public.visits v
       set agent_id = _new_agent,
           route_order = t.new_order
      from target t
     where v.route_assignment_id = t.id
       and v.company_id = v_company
       and v.status = 'scheduled'::visit_status
       and v.scheduled_date >= v_today
    returning 1
  )
  select count(*) into v_count from upd;

  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
create or replace function public.remove_location_from_route(_location_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_deleted int := 0;
  v_label   text;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Only owners and dispatchers can repair routes' using errcode = '42501';
  end if;
  if v_company is null then return 0; end if;

  -- Reads properties directly rather than the `locations` compat view: the view
  -- is security_invoker and this runs as definer, so it would not be fenced.
  select coalesce(nullif(btrim(p.nickname), ''), p.line1)
    into v_label
  from public.properties p
  where p.id = _location_id and p.company_id = v_company;

  if v_label is null then
    return 0;   -- not this tenant's property: behave as if it does not exist
  end if;

  update public.route_assignments
     set active = false,
         end_date = coalesce(end_date, current_date),
         updated_at = now()
   where property_id = _location_id
     and company_id = v_company
     and active;

  delete from public.visits
   where property_id = _location_id
     and company_id = v_company
     and scheduled_date >= current_date
     and status = 'scheduled'::visit_status;
  get diagnostics v_deleted = row_count;

  insert into public.route_change_log
    (company_id, property_id, location_label, action, source, actor_id, details)
  values
    (v_company, _location_id, v_label, 'removed_from_route', 'route_sync_repair', auth.uid(),
     jsonb_build_object('visits_deleted', v_deleted));

  return v_deleted;
end;
$$;

revoke execute on function public.reorder_route_stops(uuid,integer,uuid[],date) from anon;
revoke execute on function public.clear_route_stops(uuid,integer,uuid[])        from anon;
revoke execute on function public.reassign_route_stops(uuid,integer,uuid[],uuid) from anon;
revoke execute on function public.remove_location_from_route(uuid)              from anon;
grant execute on function public.reorder_route_stops(uuid,integer,uuid[],date) to authenticated, service_role;
grant execute on function public.clear_route_stops(uuid,integer,uuid[])        to authenticated, service_role;
grant execute on function public.reassign_route_stops(uuid,integer,uuid[],uuid) to authenticated, service_role;
grant execute on function public.remove_location_from_route(uuid)              to authenticated, service_role;
