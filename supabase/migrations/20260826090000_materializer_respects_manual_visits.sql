-- The materializer only ever asked "does a visit exist for THIS assignment on
-- this date?", so a visit a dispatcher added by hand -- which carries no
-- route_assignment_id at all -- was invisible to it, and it happily scheduled
-- the same pool a second time on the same day. Since
-- visits_one_live_per_property_date landed that second row no longer slips
-- through: it raises 23505, and because the whole cadence is one INSERT inside
-- a plpgsql function, ONE tenant's hand-added visit aborted the 04:15 run for
-- EVERY tenant. Two changes below, and they are independent on purpose:
--
--   1. The cadence now skips any date that already has a live visit for that
--      property, however that visit got there. The hand-added visit is
--      authoritative: a human deliberately put that pool on that day, whereas
--      the materializer is an unattended backfill guessing from a recurring
--      pattern. When the two disagree the human wins, and the route visit is
--      simply not created. (A route visit is not "owed" -- the pool gets
--      serviced that day either way.)
--   2. ON CONFLICT loses its conflict target. Targeting the assignment index
--      meant every OTHER unique index on visits could still abort the run, and
--      the property/date one now genuinely can: two materializer passes racing
--      (the nightly cron and a client calling materialize_my_route_visits) can
--      both clear the NOT EXISTS check in step 1 and then collide on insert.
--      A bare DO NOTHING makes this idempotent against every unique index
--      rather than just the one we happened to name.

create or replace function public.materialize_route_visits(days_ahead integer default 14)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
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
       -- Whatever is already on the board for this pool on this day wins,
       -- linked to an assignment or not. Mirrors the predicate of
       -- visits_one_live_per_property_date exactly, so what we filter out here
       -- is precisely what the index would have rejected.
       and not exists (
         select 1
           from public.visits v
          where v.company_id = c.company_id
            and v.property_id = c.property_id
            and v.scheduled_date = d::date
            and v.status <> 'cancelled'
            and v.job_id is null
       )
  ),
  ins as (
    insert into public.visits
      (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
       visit_type, route_order, status)
    select company_id, id, property_id, agent_id, sched,
           'recurring'::visit_type, route_order, 'scheduled'::visit_status
      from dates
    on conflict do nothing
    returning 1
  )
  select count(*) into inserted_count from ins;
  return inserted_count;
end;
$function$;

create or replace function public.materialize_my_route_visits(_start date, _end date)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
       -- Same rule as the nightly function: a visit already on the board for
       -- this pool on this day is authoritative, assignment-linked or not.
       and not exists (
         select 1
           from public.visits v
          where v.company_id = c.company_id
            and v.property_id = c.property_id
            and v.scheduled_date = d::date
            and v.status <> 'cancelled'
            and v.job_id is null
       )
  ),
  ins as (
    insert into public.visits
      (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
       visit_type, route_order, status)
    select company_id, id, property_id, agent_id, sched,
           'recurring'::visit_type, route_order, 'scheduled'::visit_status
      from dates
    on conflict do nothing
    returning 1
  )
  select count(*) into v_created from ins;

  return v_created;
end;
$function$;
