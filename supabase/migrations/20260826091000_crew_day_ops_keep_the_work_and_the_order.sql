-- Crew-level day operations: release a weekday, hand it to somebody, have two
-- technicians trade days.
--
-- All three used to answer a slightly different question than the dispatcher
-- asked. They stopped at `scheduled_date > current_date`, so the day the
-- dispatcher is standing in never moved; releasing a day DELETED its work
-- instead of releasing it; and handing a day over dropped a technician onto
-- stops without ever looking at the board he already had, so two crews landed
-- on one day sharing one set of stop numbers.

-- unassign_route_day ------------------------------------------------------
create or replace function public.unassign_route_day(_agent uuid, _day integer)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_ids uuid[];
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null then return 0; end if;
  if _agent is null or _day is null then return 0; end if;

  -- Same key shape the other day operations lock on, so a release and an
  -- assignment of the same tech-day queue up instead of interleaving.
  perform pg_advisory_xact_lock(hashtext(v_company::text || ':' || _agent::text || ':' || _day::text));

  select array_agg(id) into v_ids
    from public.route_assignments
   where company_id = v_company
     and agent_id = _agent
     and day_of_week = _day
     and coalesce(active, true) = true
     and (end_date is null or end_date >= current_date);

  if v_ids is null or array_length(v_ids, 1) is null then
    return 0;
  end if;

  -- This used to DELETE every future visit on the day. Clearing a technician
  -- says who is not working the day; it says nothing about whether the work
  -- exists. The deleted stops came back only if the 04:15 materializer
  -- happened to reach them - and it skips assignments with no agent, so a day
  -- released and left released came back never. A released day now keeps every
  -- visit exactly where it is and simply stops naming a technician, which is
  -- also what the dialog's own toast has always promised: the stops stay put.
  --
  -- Today counts. The old cutoff was `> current_date`, which left the tech's
  -- phone showing a day he has just been taken off. Work he has started or
  -- finished is his and stays his: a visit with started_at or a status past
  -- 'scheduled' is a record of what happened, not a plan that can be reassigned.
  update public.visits
     set agent_id = null
   where company_id = v_company
     and route_assignment_id = any(v_ids)
     and status = 'scheduled'::visit_status
     and started_at is null
     and scheduled_date >= current_date;

  update public.route_assignments
     set agent_id = null
   where id = any(v_ids)
     and company_id = v_company;

  -- Anything the tech still holds on this weekday (a stop already past its
  -- end_date, which the sweep above deliberately leaves alone) is now the whole
  -- of that board, so it has to read 1..n rather than keep the gaps the
  -- released stops left behind.
  with ranked as (
    select ra.id, row_number() over (order by ra.route_order nulls last, ra.id) as rn
      from public.route_assignments ra
     where ra.company_id = v_company
       and ra.agent_id = _agent
       and ra.day_of_week = _day
       and coalesce(ra.active, true) = true
  )
  update public.route_assignments ra
     set route_order = r.rn
    from ranked r
   where ra.id = r.id
     and ra.company_id = v_company
     and ra.route_order is distinct from r.rn;

  return array_length(v_ids, 1);
end;
$function$;

-- assign_route_day_tech ---------------------------------------------------
-- The signature grows an optional id list, so the caller can name the crew it
-- means. Dropping first: adding a defaulted argument to the old function would
-- leave both versions installed and PostgREST would keep calling the old one.
drop function if exists public.assign_route_day_tech(integer, uuid);

create or replace function public.assign_route_day_tech(
  _day integer,
  _new_agent uuid,
  _assignment_ids uuid[] default null
)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_ids uuid[];
  v_claimed integer := 0;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null then return 0; end if;
  if _day is null or _new_agent is null then return 0; end if;

  if not exists (
    select 1 from public.profiles p where p.id = _new_agent and p.company_id = v_company
  ) then
    raise exception 'Unknown technician' using errcode = '42501';
  end if;

  -- Two locks: the day's unassigned pile, which two dispatchers can reach for
  -- at once, and the receiving tech's board, which is about to be renumbered.
  perform pg_advisory_xact_lock(hashtext(v_company::text || ':unassigned:' || _day::text));
  perform pg_advisory_xact_lock(hashtext(v_company::text || ':' || _new_agent::text || ':' || _day::text));

  -- _assignment_ids is how a caller says WHICH stops it means. Without it this
  -- claims every stop on the weekday that currently has no technician, which
  -- is what the day-crews dialog shows as one "Unassigned stops" row and what
  -- its count promises - but it also swallows a stop deliberately parked with
  -- no tech, which was never part of the crew being handed over. A caller that
  -- knows the crew it released passes those ids and gets exactly them; ids
  -- that are no longer claimable (someone else took them, or they are on
  -- another day) are skipped rather than fought over, and the returned count
  -- is what actually changed hands.
  select array_agg(ra.id) into v_ids
    from public.route_assignments ra
   where ra.company_id = v_company
     and ra.agent_id is null
     and ra.day_of_week = _day
     and coalesce(ra.active, true) = true
     and (ra.end_date is null or ra.end_date >= current_date)
     and (_assignment_ids is null or ra.id = any(_assignment_ids));

  if v_ids is null or array_length(v_ids, 1) is null then
    return 0;
  end if;

  update public.route_assignments
     set agent_id = _new_agent
   where id = any(v_ids)
     and company_id = v_company;
  v_claimed := array_length(v_ids, 1);

  -- The tech may already work this weekday. Merging a crew into his board used
  -- to leave both sets numbered from 1, so he opened his phone to two stop 1s
  -- and no order at all. His own stops keep their sequence and the arriving
  -- ones queue up behind them, 1..n with no ties.
  with ranked as (
    select ra.id,
           row_number() over (
             order by (ra.id = any(v_ids))::int, ra.route_order nulls last, ra.id
           ) as rn
      from public.route_assignments ra
     where ra.company_id = v_company
       and ra.agent_id = _new_agent
       and ra.day_of_week = _day
       and coalesce(ra.active, true) = true
  )
  update public.route_assignments ra
     set route_order = r.rn
    from ranked r
   where ra.id = r.id
     and ra.company_id = v_company
     and ra.route_order is distinct from r.rn;

  -- Put the new tech on the work the release left behind, in his board's order.
  -- Only the stops changing hands are touched: the visits he already had may
  -- carry a hand-picked order for a particular date and that is not this
  -- operation's business.
  update public.visits v
     set agent_id = _new_agent,
         route_order = ra.route_order
    from public.route_assignments ra
   where ra.id = v.route_assignment_id
     and ra.company_id = v_company
     and v.company_id = v_company
     and v.route_assignment_id = any(v_ids)
     and v.status = 'scheduled'::visit_status
     and v.started_at is null
     and v.scheduled_date >= current_date;

  -- And fill in what is missing. A stop can be sitting on the board with no
  -- visits at all - parked with no tech since it was created, or released long
  -- enough ago that its visits have been serviced - and the materializer will
  -- not touch it until 04:15 tomorrow. The horizon and the cadence arithmetic
  -- are the materializer's, so this produces exactly the rows tonight's run
  -- would have, only now.
  --
  -- The `not exists` is the new one-live-visit-per-pool-per-date index, checked
  -- rather than tripped over: a pool that already has a live visit on one of
  -- these dates (a job, an ad-hoc stop, another crew) keeps it and no second
  -- one is created. The handler below is for the race the check cannot cover.
  with cadence as (
    select ra.id, ra.property_id, ra.route_order, ra.end_date,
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
       and ra.id = any(v_ids)
  ),
  dates as (
    select c.*, d::date as sched
      from cadence c,
           generate_series(current_date, current_date + 14, interval '1 day') as d
     where extract(dow from d)::int = _day
       and (d::date - c.anchor) >= 0
       and ((d::date - c.anchor) % c.iv) = 0
       and (c.end_date is null or d::date <= c.end_date)
  ),
  eligible as (
    select dates.* from dates
     where not exists (
       select 1 from public.visits x
        where x.company_id = v_company
          and x.property_id = dates.property_id
          and x.scheduled_date = dates.sched
          and x.status <> 'cancelled'::visit_status
          and x.job_id is null)
  )
  insert into public.visits
    (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
     visit_type, route_order, status)
  select v_company, id, property_id, _new_agent, sched,
         'recurring'::visit_type, route_order, 'scheduled'::visit_status
    from eligible
  on conflict (company_id, route_assignment_id, scheduled_date)
    where route_assignment_id is not null do nothing;

  return v_claimed;
exception
  when unique_violation then
    -- Everything above rolls back together, so the board is untouched rather
    -- than half handed over. All the dispatcher needs is a reason and a verb.
    raise exception 'Somebody else changed this day while it was being handed over - one of these pools already has a visit booked on the same date. Refresh the board and try again.'
      using errcode = '23505';
end;
$function$;

-- Recreating the function would otherwise inherit Supabase's default grant to
-- `anon`, which the execute-grant lockdown took away from every route RPC.
revoke all on function public.assign_route_day_tech(integer, uuid, uuid[]) from anon, public;
grant execute on function public.assign_route_day_tech(integer, uuid, uuid[]) to authenticated, service_role;

-- swap_route_day_techs ----------------------------------------------------
create or replace function public.swap_route_day_techs(_agent_a uuid, _day_a integer, _agent_b uuid, _day_b integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_a uuid[];
  v_b uuid[];
  v_all uuid[];
  v_key integer;
  v_moved integer := 0;
  v_n integer := 0;
  v_kept integer := 0;
begin
  if not public.has_company_role(array['owner','dispatcher']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_company is null then
    return jsonb_build_object('moved_a', 0, 'moved_b', 0);
  end if;
  if _day_a is null or _day_b is null then
    raise exception 'Both days are required';
  end if;

  -- Both techs must belong to the caller's tenant. A null agent is allowed
  -- (that is an unassigned day being swapped in).
  if (_agent_a is not null and not exists (
        select 1 from public.profiles p where p.id=_agent_a and p.company_id=v_company))
     or (_agent_b is not null and not exists (
        select 1 from public.profiles p where p.id=_agent_b and p.company_id=v_company)) then
    raise exception 'Unknown technician' using errcode = '42501';
  end if;

  -- One technician on both sides is the one input the dialog can offer that
  -- cannot mean anything: every stop is written back to the tech who already
  -- had it, and the screen still reports a successful swap. Say what happened
  -- instead of nodding.
  if _agent_a is not distinct from _agent_b then
    raise exception 'Pick two different technicians. Swapping a technician with themselves leaves every stop where it was; to change which weekday a crew works, move the day instead.';
  end if;

  -- Lock the destinations as well as the sources - (_agent_b, _day_a) and
  -- (_agent_a, _day_b) are what this writes, and they are where the mirror
  -- image of this swap would collide. Taken in sorted order so two concurrent
  -- swaps can never hold each other's key.
  for v_key in
    select distinct hashtext(v_company::text || ':' || coalesce(t.a::text, 'unassigned') || ':' || t.d::text) as k
      from (values (_agent_a, _day_a), (_agent_b, _day_b), (_agent_b, _day_a), (_agent_a, _day_b)) as t(a, d)
     order by k
  loop
    perform pg_advisory_xact_lock(v_key);
  end loop;

  select array_agg(id) into v_a from public.route_assignments
   where company_id = v_company
     and agent_id is not distinct from _agent_a and day_of_week = _day_a
     and coalesce(active, true) = true and (end_date is null or end_date >= current_date);
  select array_agg(id) into v_b from public.route_assignments
   where company_id = v_company
     and agent_id is not distinct from _agent_b and day_of_week = _day_b
     and coalesce(active, true) = true and (end_date is null or end_date >= current_date);

  v_all := coalesce(v_a, '{}'::uuid[]) || coalesce(v_b, '{}'::uuid[]);
  if array_length(v_all, 1) is null then
    return jsonb_build_object('moved_a', 0, 'moved_b', 0,
                              'visits_moved', 0, 'visits_kept_with_previous_tech', 0);
  end if;

  -- Counted before anything moves: work today that stays where it is.
  select count(*) into v_kept
    from public.visits v
   where v.company_id = v_company
     and v.route_assignment_id = any(v_all)
     and v.scheduled_date >= current_date
     and (v.status <> 'scheduled'::visit_status or v.started_at is not null);

  if v_a is not null then
    update public.route_assignments set agent_id = _agent_b
     where id = any(v_a) and company_id = v_company;
  end if;
  if v_b is not null then
    update public.route_assignments set agent_id = _agent_a
     where id = any(v_b) and company_id = v_company;
  end if;

  -- TODAY MOVES. The old cutoff was `scheduled_date > current_date`, so a swap
  -- made at 6am left today's stop on the technician the dispatcher had just
  -- swapped off it: the board said one thing and the truck did another, on the
  -- one day that could not be fixed later. A swap is a statement about who
  -- works the day, and the nearest day is the one it is usually made for.
  --
  -- What does not move is work already begun or already done. A visit with
  -- started_at, or any status past 'scheduled', is a record of what a
  -- particular person did; handing that to somebody else would rewrite it.
  -- Those stay with the tech who holds them and are reported back as
  -- visits_kept_with_previous_tech, so the caller can say so.
  update public.visits v set agent_id = _agent_b
   where v.company_id = v_company
     and v.route_assignment_id = any(coalesce(v_a, '{}'::uuid[]))
     and v.status = 'scheduled'::visit_status
     and v.started_at is null
     and v.scheduled_date >= current_date;
  get diagnostics v_moved = row_count;

  update public.visits v set agent_id = _agent_a
   where v.company_id = v_company
     and v.route_assignment_id = any(coalesce(v_b, '{}'::uuid[]))
     and v.status = 'scheduled'::visit_status
     and v.started_at is null
     and v.scheduled_date >= current_date;
  get diagnostics v_n = row_count;
  v_moved := v_moved + v_n;

  -- A swap between two different weekdays can drop a crew onto a day the
  -- receiving tech already works. That used to merge the two boards without
  -- touching route_order, so he got two stop 1s and no way to tell which came
  -- first. The stops he already had keep their sequence; the arriving crew
  -- queues up behind them.
  if _agent_b is not null then
    with ranked as (
      select ra.id,
             row_number() over (
               order by (ra.id = any(coalesce(v_a, '{}'::uuid[])))::int,
                        ra.route_order nulls last, ra.id
             ) as rn
        from public.route_assignments ra
       where ra.company_id = v_company
         and ra.agent_id = _agent_b
         and ra.day_of_week = _day_a
         and coalesce(ra.active, true) = true
    )
    update public.route_assignments ra
       set route_order = r.rn
      from ranked r
     where ra.id = r.id and ra.company_id = v_company
       and ra.route_order is distinct from r.rn;
  end if;

  if _agent_a is not null then
    with ranked as (
      select ra.id,
             row_number() over (
               order by (ra.id = any(coalesce(v_b, '{}'::uuid[])))::int,
                        ra.route_order nulls last, ra.id
             ) as rn
        from public.route_assignments ra
       where ra.company_id = v_company
         and ra.agent_id = _agent_a
         and ra.day_of_week = _day_b
         and coalesce(ra.active, true) = true
    )
    update public.route_assignments ra
       set route_order = r.rn
      from ranked r
     where ra.id = r.id and ra.company_id = v_company
       and ra.route_order is distinct from r.rn;
  end if;

  -- The stops that changed hands carry their new number onto the visits, so
  -- the phone and the board agree about the order of the day.
  update public.visits v
     set route_order = ra.route_order
    from public.route_assignments ra
   where ra.id = v.route_assignment_id
     and ra.company_id = v_company
     and v.company_id = v_company
     and v.route_assignment_id = any(v_all)
     and v.status = 'scheduled'::visit_status
     and v.started_at is null
     and v.scheduled_date >= current_date
     and v.route_order is distinct from ra.route_order;

  return jsonb_build_object(
    'moved_a', coalesce(array_length(v_a, 1), 0),
    'moved_b', coalesce(array_length(v_b, 1), 0),
    'visits_moved', v_moved,
    'visits_kept_with_previous_tech', v_kept
  );
exception
  when unique_violation then
    raise exception 'Somebody else changed one of these days while the swap was running - a pool would end up with two visits on the same date. Refresh the board and try again.'
      using errcode = '23505';
end;
$function$;
