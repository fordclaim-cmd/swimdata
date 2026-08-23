-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182210 as "port_rpcs_04_route_day_ops".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 4/6 — day-level route operations.
--
-- assign_route_day_tech is the sharpest example of why tenant scope matters
-- here: the original claims EVERY unassigned stop for a weekday, platform-wide.
-- Run by one company's dispatcher it would have swept up every other company's
-- orphaned stops and handed them to their own tech.

create or replace function public.unassign_route_day(_agent uuid, _day integer)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_ids uuid[];
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null then return 0; end if;

  select array_agg(id) into v_ids
    from public.route_assignments
   where company_id = v_company
     and agent_id = _agent
     and day_of_week = _day
     and coalesce(active, true) = true
     and (end_date is null or end_date >= current_date);

  if v_ids is null or array_length(v_ids,1) is null then
    return 0;
  end if;

  delete from public.visits
   where route_assignment_id = any(v_ids)
     and company_id = v_company
     and status = 'scheduled'::visit_status
     and scheduled_date > current_date;

  update public.route_assignments
     set agent_id = null, updated_at = now()
   where id = any(v_ids)
     and company_id = v_company;

  return array_length(v_ids, 1);
end;
$function$;

create or replace function public.assign_route_day_tech(_day integer, _new_agent uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_count integer;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null then return 0; end if;

  if not exists (
    select 1 from public.profiles p where p.id = _new_agent and p.company_id = v_company
  ) then
    raise exception 'Unknown technician' using errcode = '42501';
  end if;

  update public.route_assignments
     set agent_id = _new_agent, updated_at = now()
   where company_id = v_company
     and agent_id is null
     and day_of_week = _day
     and coalesce(active, true) = true
     and (end_date is null or end_date >= current_date);
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

create or replace function public.swap_route_day_techs(_agent_a uuid, _day_a integer, _agent_b uuid, _day_b integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_a uuid[];
  v_b uuid[];
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null then
    return jsonb_build_object('moved_a', 0, 'moved_b', 0);
  end if;

  -- Both techs must belong to the caller's tenant. A null agent is allowed
  -- (that is an unassigned day being swapped in).
  if (_agent_a is not null and not exists (
        select 1 from public.profiles p where p.id=_agent_a and p.company_id=v_company))
     or (_agent_b is not null and not exists (
        select 1 from public.profiles p where p.id=_agent_b and p.company_id=v_company)) then
    raise exception 'Unknown technician' using errcode = '42501';
  end if;

  select array_agg(id) into v_a from public.route_assignments
   where company_id = v_company
     and agent_id is not distinct from _agent_a and day_of_week = _day_a
     and coalesce(active, true) = true and (end_date is null or end_date >= current_date);
  select array_agg(id) into v_b from public.route_assignments
   where company_id = v_company
     and agent_id is not distinct from _agent_b and day_of_week = _day_b
     and coalesce(active, true) = true and (end_date is null or end_date >= current_date);

  if v_a is not null then
    update public.route_assignments set agent_id = _agent_b, updated_at = now()
     where id = any(v_a) and company_id = v_company;
    update public.visits set agent_id = _agent_b
     where route_assignment_id = any(v_a) and company_id = v_company
       and status = 'scheduled'::visit_status and scheduled_date > current_date;
  end if;

  if v_b is not null then
    update public.route_assignments set agent_id = _agent_a, updated_at = now()
     where id = any(v_b) and company_id = v_company;
    update public.visits set agent_id = _agent_a
     where route_assignment_id = any(v_b) and company_id = v_company
       and status = 'scheduled'::visit_status and scheduled_date > current_date;
  end if;

  return jsonb_build_object(
    'moved_a', coalesce(array_length(v_a,1), 0),
    'moved_b', coalesce(array_length(v_b,1), 0)
  );
end;
$function$;

revoke execute on function public.unassign_route_day(uuid,integer)                     from anon;
revoke execute on function public.assign_route_day_tech(integer,uuid)                  from anon;
revoke execute on function public.swap_route_day_techs(uuid,integer,uuid,integer)      from anon;
grant execute on function public.unassign_route_day(uuid,integer)                 to authenticated, service_role;
grant execute on function public.assign_route_day_tech(integer,uuid)              to authenticated, service_role;
grant execute on function public.swap_route_day_techs(uuid,integer,uuid,integer)  to authenticated, service_role;
