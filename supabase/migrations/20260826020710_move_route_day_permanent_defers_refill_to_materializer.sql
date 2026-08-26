-- Follow-up to move_route_day_exception_model_and_collision_aware_preview.
-- The permanent branch used to also park a cancelled row on any cadence date it
-- could not fill, to stop the nightly cron walking into the same collision.
-- Both materializers now filter that case themselves and take an untargeted
-- ON CONFLICT DO NOTHING, so the cron cannot abort there any more -- and a
-- parked row would outlive the conflict that justified it and suppress a refill
-- the pool is entitled to once the conflicting visit goes away. The permanent
-- branch now simply reports the date as already filled and leaves it to the
-- materializer. Parking stays where it is load-bearing: the 'once' branch,
-- where it is the only thing holding the vacated occurrence shut.
create or replace function public.move_route_day(
  _agent     uuid,
  _from_day  integer,
  _to_day    integer,
  _from_date date,
  _mode      text default 'permanent',
  _dry_run   boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
-- ---------------------------------------------------------------------------
-- WHAT A MOVE MEANS.  Nothing else in the schema says it, so it is said here.
--
-- 'once' displaces a single day's stops and leaves the standing schedule alone:
-- the route_assignment keeps its weekday, its anchor and its cadence, and the
-- moved visit keeps its route_assignment_id so it is still recognisably that
-- assignment's occurrence.  The occurrence the move vacates has to be recorded
-- somewhere, or the materializer just refills it -- that was the duplicate the
-- owner kept hitting: the pool sat on the old day AND the new one, and the
-- 04:15 cron (or merely opening the Schedule page, which calls
-- materialize_my_route_visits) put the old one back overnight.  Both
-- materializers dedup on visits_assignment_date_uk
-- (company_id, route_assignment_id, scheduled_date), so a row sitting in that
-- key is exactly how you say "this occurrence is already accounted for".  We
-- park a status='cancelled' row there, tagged in skip_reason.  Cancelled rows
-- are excluded from visits_one_live_per_property_date, from route_board_week
-- and from route_sync_issues, so a parked row is invisible to dispatchers; it
-- exists only to hold the cadence slot shut.  Moving the day back deletes the
-- parked row and returns the visit, which is what makes the operation its own
-- inverse.
--
-- 'permanent' rewrites the standing schedule: the assignments change weekday,
-- their materialised future is rebuilt from the new anchor, and one-time
-- exceptions parked on the old weekday are dropped, because they no longer
-- describe anything.
--
-- Both modes are collision-aware rather than collision-prone.  The database now
-- enforces one live visit per pool per date (visits_one_live_per_property_date)
-- and one active assignment per pool per weekday (assignments_unique_active_day).
-- Anything that would trip either index is classified up front, left out of the
-- write and counted in the result, so a dispatcher gets a number to act on
-- instead of a raw 23505 and a rolled-back transaction.
--
-- The preview and the real run share one classification pass; _dry_run only
-- gates the write statements at the end.  They cannot drift apart.
--
-- On reversibility: a move and its reverse compose to identity whenever the
-- reverse date is the mirror of the forward one (target = source + delta, no
-- week wrap).  When the requested target would land in the past the target is
-- pushed a week forward, and that week is not recoverable from the reverse
-- call's arguments -- the reverse then lands one week on rather than back where
-- it started.
-- ---------------------------------------------------------------------------
declare
  -- Tag on every row this function parks.  LIKE has no character classes in
  -- Postgres, so the bracket is a literal and the prefix match is exact.  Only
  -- rows carrying it are ever reclaimed; a visit a human cancelled is untouchable.
  c_tag constant text := '[route-move] ';

  v_company       uuid := (select public.auth_company_id());
  v_actor         uuid := auth.uid();
  v_target_date   date;
  v_delta         int;

  v_stops         int := 0;
  v_blocked_stops int := 0;
  v_visits_moved  int := 0;
  v_visits_created int := 0;
  v_visits_removed int := 0;
  v_conflicts     int := 0;
  v_protected     int := 0;
  v_base_order    int := 0;
  v_existing_tgt  int := 0;
  v_parked        int := 0;
  v_unparked      int := 0;
  v_slots_filled  int := 0;
  v_max_order     int := 0;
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

  -- Completed / skipped work on the source date is never touched.
  select count(*) into v_protected
    from public.visits v
   where v.company_id = v_company
     and v.agent_id = _agent
     and v.scheduled_date = _from_date
     and v.status not in ('scheduled'::visit_status, 'cancelled'::visit_status);

  -- =========================== once ==========================================
  if _mode = 'once' then
    -- Dropped first because "on commit drop" only fires at commit: a preview and
    -- a real run inside one transaction used to collide on the leftover table.
    drop table if exists _mrd_once;
    create temp table _mrd_once (
      visit_id      uuid primary key,
      property_id   uuid,
      assignment_id uuid,
      src_order     int,
      job_bound     boolean,
      rn            int,
      blocked       boolean not null default false,
      block_reason  text,
      unpark_id     uuid,
      park_source   boolean not null default false
    ) on commit drop;

    insert into _mrd_once (visit_id, property_id, assignment_id, src_order, job_bound, rn)
    select v.id, v.property_id, v.route_assignment_id, v.route_order, (v.job_id is not null),
           row_number() over (order by v.route_order nulls last, v.id)
      from public.visits v
     where v.company_id = v_company
       and v.agent_id   = _agent
       and v.scheduled_date = _from_date
       and v.status = 'scheduled'::visit_status;

    -- A slot this same tool parked earlier, sitting on the date we are moving
    -- back onto.  Clearing it is what lets an undo land at all.
    update _mrd_once o
       set unpark_id = t.id
      from public.visits t
     where t.company_id = v_company
       and t.route_assignment_id = o.assignment_id
       and t.scheduled_date = v_target_date
       and t.status = 'cancelled'::visit_status
       and t.skip_reason like c_tag || '%';

    -- Blocked: another live visit already owns this pool on the target date.
    -- The old guard read "same agent, same pool", so a second technician's stop
    -- was invisible to it and the update walked straight into the unique index.
    update _mrd_once o
       set blocked = true, block_reason = 'pool already has a visit that day'
     where o.job_bound = false
       and exists (
         select 1 from public.visits x
          where x.company_id = v_company
            and x.property_id = o.property_id
            and x.scheduled_date = v_target_date
            and x.status <> 'cancelled'::visit_status
            and x.job_id is null
            and x.id <> o.visit_id);

    -- Blocked: the assignment's own key on the target date is held by a row we
    -- are not entitled to remove -- a hand-cancelled visit, or completed work.
    update _mrd_once o
       set blocked = true,
           block_reason = coalesce(o.block_reason, 'that date already belongs to this assignment')
     where o.assignment_id is not null
       and exists (
         select 1 from public.visits t
          where t.company_id = v_company
            and t.route_assignment_id = o.assignment_id
            and t.scheduled_date = v_target_date
            and t.id <> o.visit_id
            and (o.unpark_id is null or t.id <> o.unpark_id));

    -- Does the cadence actually own the date being vacated?  Only then would the
    -- materializer refill it, and only then is parking the slot warranted.  The
    -- arithmetic below is materialize_route_visits' own anchor arithmetic; if
    -- that ever changes, this has to change with it.
    update _mrd_once o
       set park_source = true
      from (
        select ra.id,
               (coalesce(ra.anchor_date, ra.created_at::date)
                 + ((ra.day_of_week
                     - extract(dow from coalesce(ra.anchor_date, ra.created_at::date))::int
                     + 7) % 7)) as anchor,
               case ra.visit_frequency::text
                 when 'biweekly' then 14 when 'monthly' then 28 else 7 end as iv,
               ra.day_of_week, ra.end_date
          from public.route_assignments ra
         where ra.company_id = v_company
           and coalesce(ra.active, true) = true
           and ra.agent_id is not null
           and ra.day_of_week is not null
      ) c
     where c.id = o.assignment_id
       and o.blocked = false
       and c.day_of_week = _from_day
       and (c.end_date is null or _from_date <= c.end_date)
       and (_from_date - c.anchor) >= 0
       and ((_from_date - c.anchor) % c.iv) = 0;

    select count(*) filter (where not blocked),
           count(*) filter (where blocked),
           count(*) filter (where not blocked and park_source),
           count(*) filter (where not blocked and unpark_id is not null)
      into v_visits_moved, v_conflicts, v_parked, v_unparked
      from _mrd_once;

    if not _dry_run and v_visits_moved > 0 then
      -- Order matters: the parked row holds the very key the update needs.
      delete from public.visits t
       using _mrd_once o
       where o.blocked = false and o.unpark_id is not null and t.id = o.unpark_id;

      select coalesce(max(v2.route_order), 0) into v_max_order
        from public.visits v2
       where v2.company_id = v_company
         and v2.agent_id = _agent
         and v2.scheduled_date = v_target_date
         and v2.status <> 'cancelled'::visit_status;

      update public.visits v
         set scheduled_date = v_target_date,
             route_order    = v_max_order + o.rn
        from _mrd_once o
       where v.id = o.visit_id and v.company_id = v_company and o.blocked = false;

      -- Park the vacated occurrence.  This is the whole fix for the overnight
      -- duplicate: the slot is now occupied, so neither materializer refills it.
      insert into public.visits
        (company_id, route_assignment_id, service_agreement_id, property_id, agent_id,
         scheduled_date, visit_type, route_order, status, skip_reason, created_by)
      select v_company, o.assignment_id, v.service_agreement_id, o.property_id, _agent,
             _from_date, 'recurring'::visit_type, o.src_order, 'cancelled'::visit_status,
             c_tag || 'moved to ' || to_char(v_target_date, 'YYYY-MM-DD'), v_actor
        from _mrd_once o
        join public.visits v on v.id = o.visit_id
       where o.blocked = false and o.park_source
      on conflict (company_id, route_assignment_id, scheduled_date)
        where route_assignment_id is not null do nothing;
    end if;

    return jsonb_build_object(
      'dry_run', _dry_run, 'mode', 'once',
      'from_date', _from_date, 'target_date', v_target_date,
      'visits_moved', v_visits_moved,
      'conflicts', v_conflicts,
      'protected_visits', v_protected,
      'exceptions_parked', v_parked,
      'exceptions_cleared', v_unparked,
      'blocked', coalesce(
        (select jsonb_agg(jsonb_build_object('property_id', o.property_id, 'reason', o.block_reason)
                          order by o.rn)
           from _mrd_once o where o.blocked), '[]'::jsonb));
  end if;

  -- ========================= permanent =======================================
  drop table if exists _mrd_mv;
  create temp table _mrd_mv (
    id uuid primary key, property_id uuid, ord int, iv int, rn int,
    blocked boolean not null default false, block_reason text
  ) on commit drop;

  insert into _mrd_mv (id, property_id, ord, iv)
  select ra.id, ra.property_id, ra.route_order,
         case ra.visit_frequency::text
           when 'biweekly' then 14 when 'monthly' then 28 else 7   -- weekly, twice_weekly, custom
         end
    from public.route_assignments ra
   where ra.company_id = v_company
     and ra.agent_id = _agent
     and ra.day_of_week = _from_day
     and coalesce(ra.active, true) = true
     and (ra.end_date is null or ra.end_date >= _from_date);

  -- assignments_unique_active_day is (company, property, weekday) WHERE active;
  -- it does not care which technician holds the other row.  A pool already served
  -- on the target weekday by anyone cannot also be moved onto it, and that update
  -- is what used to abort the whole RPC with a raw 23505 after a clean preview.
  -- Blocked pools are left exactly where they are and reported back.
  update _mrd_mv m
     set blocked = true, block_reason = 'pool already has an active stop on that weekday'
   where exists (
     select 1 from public.route_assignments r2
      where r2.company_id = v_company
        and r2.property_id = m.property_id
        and r2.day_of_week = _to_day
        and r2.active
        and r2.id <> m.id);

  with ranked as (
    select id, row_number() over (order by ord nulls last, id) as rn
      from _mrd_mv where blocked = false)
  update _mrd_mv m set rn = ranked.rn from ranked where ranked.id = m.id;

  select count(*) filter (where not blocked), count(*) filter (where blocked)
    into v_stops, v_blocked_stops from _mrd_mv;

  -- What is already standing on the target day.  This used to report max(route_order),
  -- which is an ordering cursor, not a count of anything.
  select count(*), coalesce(max(ra.route_order), 0)
    into v_existing_tgt, v_base_order
    from public.route_assignments ra
   where ra.company_id = v_company
     and ra.agent_id = _agent
     and ra.day_of_week = _to_day
     and coalesce(ra.active, true) = true
     and (ra.end_date is null or ra.end_date >= _from_date);

  drop table if exists _mrd_del;
  create temp table _mrd_del (id uuid primary key, was_parked boolean) on commit drop;

  insert into _mrd_del (id, was_parked)
  select v.id, (v.status = 'cancelled'::visit_status)
    from public.visits v
   where v.company_id = v_company
     and v.scheduled_date >= _from_date
     and v.route_assignment_id in (select id from _mrd_mv where blocked = false)
     and (v.status = 'scheduled'::visit_status
          -- one-time exceptions on the old weekday stop meaning anything once
          -- the standing schedule itself moves
          or (v.status = 'cancelled'::visit_status and v.skip_reason like c_tag || '%'));

  select count(*) filter (where not was_parked), count(*) filter (where was_parked)
    into v_visits_removed, v_unparked from _mrd_del;

  drop table if exists _mrd_gen;
  create temp table _mrd_gen (
    assignment_id uuid, property_id uuid, ord int, sched date, action text
  ) on commit drop;

  insert into _mrd_gen (assignment_id, property_id, ord, sched, action)
  select m.id, m.property_id, v_base_order + m.rn, (v_target_date + (g * m.iv))::date, 'create'
    from _mrd_mv m
    join public.route_assignments ra on ra.id = m.id and ra.company_id = v_company
    cross join generate_series(0, 51) g
   where m.blocked = false
     and (ra.end_date is null or (v_target_date + (g * m.iv)) <= ra.end_date)
     and (v_target_date + (g * m.iv)) <= current_date + 400;

  -- The assignment's own key on that date is held by a row the delete will not
  -- clear -- completed work, or a visit someone cancelled by hand.
  update _mrd_gen x set action = 'skip'
   where exists (
     select 1 from public.visits v
      where v.company_id = v_company
        and v.route_assignment_id = x.assignment_id
        and v.scheduled_date = x.sched
        and not exists (select 1 from _mrd_del d where d.id = v.id));

  -- The pool is already live with somebody that day, so the visit cannot be
  -- created: visits_one_live_per_property_date would reject it, and the old code
  -- only looked at this technician's visits, which is how that insert used to
  -- reach the index.  Nothing is parked here -- the materializers filter this
  -- case themselves and take an untargeted ON CONFLICT DO NOTHING, so leaving the
  -- slot open is safe and lets the pool be picked up again once the conflicting
  -- visit goes away.
  update _mrd_gen x set action = 'skip'
   where x.action = 'create'
     and exists (
       select 1 from public.visits v
        where v.company_id = v_company
          and v.property_id = x.property_id
          and v.scheduled_date = x.sched
          and v.status <> 'cancelled'::visit_status
          and v.job_id is null
          and not exists (select 1 from _mrd_del d where d.id = v.id));

  select count(*) filter (where action = 'create'),
         count(*) filter (where action = 'skip')
    into v_visits_created, v_slots_filled
    from _mrd_gen;

  if not _dry_run then
    delete from public.visits v using _mrd_del d
     where v.id = d.id and v.company_id = v_company;

    update public.route_assignments ra
       set day_of_week = _to_day,
           anchor_date = v_target_date,
           route_order = v_base_order + m.rn,
           updated_at  = now()
      from _mrd_mv m
     where ra.id = m.id and ra.company_id = v_company and m.blocked = false;

    insert into public.visits
      (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
       visit_type, route_order, status)
    select v_company, x.assignment_id, x.property_id, _agent, x.sched,
           'recurring'::visit_type, x.ord, 'scheduled'::visit_status
      from _mrd_gen x where x.action = 'create'
    on conflict (company_id, route_assignment_id, scheduled_date)
      where route_assignment_id is not null do nothing;
  end if;

  return jsonb_build_object(
    'dry_run', _dry_run, 'mode', 'permanent',
    'from_date', _from_date, 'target_date', v_target_date,
    'stops', v_stops,
    'blocked_stops', v_blocked_stops,
    'existing_target_stops', v_existing_tgt,
    'visits_removed', v_visits_removed,
    'visits_created', v_visits_created,
    -- The dialog prints this one under "Future visits regenerated", so it has to
    -- be the number created.  It used to carry the DELETE count, which is both a
    -- different quantity and roughly a twentieth of it.
    'future_visits_rescheduled', v_visits_created,
    'exceptions_parked', v_parked,
    'exceptions_cleared', v_unparked,
    'slots_already_filled', v_slots_filled,
    'protected_visits', v_protected,
    'blocked', coalesce(
      (select jsonb_agg(jsonb_build_object('property_id', m.property_id, 'reason', m.block_reason))
         from _mrd_mv m where m.blocked), '[]'::jsonb));
end;
$function$;
