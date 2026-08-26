create or replace function public.reassign_route_stops(_agent uuid, _day integer, _ids uuid[], _new_agent uuid)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
-- ---------------------------------------------------------------------------
-- Handing a stop to another technician has to leave TWO boards intact, not one.
--
-- This used to append the moved stops onto coalesce(max(route_order),0) of the
-- destination and stop there: the day they came FROM kept the numbers it had,
-- so pulling stop 2 out of a three-stop day left 1, 3 -- a hole. Nothing reads
-- route_order as a rank, everything reads it as the printed stop number, so the
-- hole is visible to the tech and it compounds: moving that stop back appended
-- it at max+1, and a three-stop day came home numbered 1, 3, 4.
--
-- Both sides are now renumbered 1..n after the move, so away-and-back conserves
-- the board: same stops, same contiguous numbering, only the position within
-- the day is not remembered (nothing stores where a stop "used to" sit, and
-- inventing that is not this function's call). Moved stops land at the end of
-- the destination first, then the renumber runs, which is what keeps them in
-- the order the caller listed them rather than interleaved by old number.
-- ---------------------------------------------------------------------------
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

  -- Dropped first because "on commit drop" only fires at commit, and two calls
  -- can share one transaction.
  drop table if exists _rrs_moved;
  create temp table _rrs_moved (id uuid primary key, new_order int) on commit drop;

  insert into _rrs_moved (id, new_order)
  select a.id,
         v_base + (row_number() over (order by coalesce(a.route_order, 2147483647), a.id))::int
    from public.route_assignments a
   where a.id = any(_ids)
     and a.company_id = v_company
     and a.agent_id = _agent
     and a.day_of_week = _day
     and coalesce(a.active, true) = true;

  select count(*) into v_count from _rrs_moved;
  if v_count = 0 then
    return 0;
  end if;

  update public.route_assignments a
     set agent_id    = _new_agent,
         route_order = m.new_order,
         updated_at  = now()
    from _rrs_moved m
   where a.id = m.id and a.company_id = v_company;

  -- The crew changes on every visit still ahead of us; finished and in-progress
  -- work stays with whoever actually did it.
  update public.visits v
     set agent_id = _new_agent
    from _rrs_moved m
   where v.route_assignment_id = m.id
     and v.company_id = v_company
     and v.status = 'scheduled'::visit_status
     and v.scheduled_date >= v_today;

  -- Renumber BOTH days 1..n. This is the fix: the source day is as much a
  -- board as the destination, and it is the one the old code never touched.
  with ranked as (
    select a.id,
           row_number() over (partition by a.agent_id
                              order by coalesce(a.route_order, 2147483647), a.id) as rn
      from public.route_assignments a
     where a.company_id = v_company
       and a.day_of_week = _day
       and a.agent_id in (_agent, _new_agent)
       and coalesce(a.active, true) = true
  )
  update public.route_assignments a
     set route_order = r.rn,
         updated_at  = now()
    from ranked r
   where a.id = r.id
     and a.company_id = v_company
     and a.route_order is distinct from r.rn;

  -- Push the settled numbering onto the visits already materialised for both
  -- days, or the tech app keeps printing the pre-move stop numbers.
  update public.visits v
     set route_order = ra.route_order
    from public.route_assignments ra
   where ra.id = v.route_assignment_id
     and ra.company_id = v_company
     and v.company_id = v_company
     and ra.day_of_week = _day
     and ra.agent_id in (_agent, _new_agent)
     and v.status = 'scheduled'::visit_status
     and v.scheduled_date >= v_today
     and v.route_order is distinct from ra.route_order;

  return v_count;
end;
$function$;
