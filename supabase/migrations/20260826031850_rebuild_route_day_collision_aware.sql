create or replace function public.rebuild_route_day(_agent uuid, _day integer, _start date, _end date, _dry_run boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
-- ---------------------------------------------------------------------------
-- Why a rebuild no longer hands a dispatcher a raw Postgres error.
--
-- The regenerate step used to insert with
--   on conflict (company_id, route_assignment_id, scheduled_date)
--     where route_assignment_id is not null do nothing
-- A conflict target names ONE arbiter index. Since
-- visits_one_live_per_property_date -- (company_id, property_id, scheduled_date)
-- where status <> 'cancelled' and job_id is null -- went live, rebuilding a day
-- on which the pool already carries a live visit (another technician's stop, a
-- hand-added visit, a leftover from an assignment that is not in this cadence)
-- violates THAT index instead. The target cannot absorb it, so the whole RPC
-- aborted with a bare 23505 for a dispatcher who had just been shown a clean
-- preview.
--
-- Both halves of the answer are here, on purpose:
--
--  * Collisions are CLASSIFIED up front, the way move_route_day now does it,
--    and returned in a `blocked` array. Silent absorption is the wrong default
--    for a bulk regenerate: "18 visits created" with three pools quietly
--    missing is indistinguishable from success, and leaves nothing to act on.
--  * The insert still carries an UNTARGETED `on conflict do nothing` as a
--    backstop -- untargeted precisely because there is more than one key. It
--    covers what a classification pass cannot see: a concurrent write landing
--    between the pass and the insert, and rows classification deliberately
--    reads as "already handled", such as the cancelled markers move_route_day
--    parks on visits_assignment_date_uk.
--
-- The preview and the real run now share one classification pass -- stale set,
-- relink set and generate set are all built before _dry_run is consulted -- so
-- a preview cannot promise something the run will not do.
--
-- Step order changed with it: orphaned visits are ADOPTED before the cadence is
-- regenerated, not after. Adopting first means a hand-added visit sitting on a
-- cadence date becomes that assignment's occurrence instead of standing in the
-- way of it, which is what a dispatcher means by it and one less collision.
-- ---------------------------------------------------------------------------
declare
  v_company uuid := (select public.auth_company_id());
  v_start date := greatest(_start, current_date);
  v_active_stops int := 0;
  v_protected int := 0;
  v_stale int := 0;
  v_created int := 0;
  v_relinked int := 0;
  v_synced int := 0;
  v_blocked int := 0;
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

  -- ======================= classification pass ===============================
  -- Dropped first because "on commit drop" only fires at commit: a preview and a
  -- real run inside one transaction would otherwise collide on the leftovers.

  -- (a) scheduled visits on this day whose assignment no longer describes them,
  --     and whose pool has no live assignment on this day to fall back to.
  drop table if exists _rrd_stale;
  create temp table _rrd_stale (id uuid primary key) on commit drop;

  insert into _rrd_stale (id)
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
          and (r2.end_date is null or r2.end_date >= v.scheduled_date));

  select count(*) into v_stale from _rrd_stale;

  -- (b) orphaned scheduled visits whose pool DOES have a live assignment here.
  --     These get adopted rather than deleted or duplicated.
  drop table if exists _rrd_link;
  create temp table _rrd_link (visit_id uuid primary key, ra_id uuid, sched date, ord int) on commit drop;

  insert into _rrd_link (visit_id, ra_id, sched, ord)
  select v.id, r2.id, v.scheduled_date, r2.route_order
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
     and not exists (select 1 from _rrd_stale s where s.id = v.id)
     and not exists (
       select 1 from public.visits v2
        where v2.company_id = v_company and v2.route_assignment_id = r2.id
          and v2.scheduled_date = v.scheduled_date and v2.id <> v.id
          and not exists (select 1 from _rrd_stale s2 where s2.id = v2.id));

  select count(*) into v_relinked from _rrd_link;

  -- (c) the cadence this day should materialise, minus what is already handled
  --     and minus what cannot be written.
  drop table if exists _rrd_gen;
  create temp table _rrd_gen (
    assignment_id uuid, property_id uuid, ord int, sched date,
    action text not null default 'create', block_reason text
  ) on commit drop;

  insert into _rrd_gen (assignment_id, property_id, ord, sched)
  select c.id, c.property_id, c.route_order, g::date
    from (
      select ra.id, ra.property_id, ra.route_order, ra.end_date,
             (coalesce(ra.anchor_date, ra.created_at::date)
               + ((_day - extract(dow from coalesce(ra.anchor_date, ra.created_at::date))::int + 7) % 7)) as anchor,
             case ra.visit_frequency::text
               when 'biweekly' then 14 when 'monthly' then 28 else 7   -- weekly, twice_weekly, custom
             end as iv
        from public.route_assignments ra
       where ra.company_id = v_company and ra.agent_id = _agent and ra.day_of_week = _day
         and coalesce(ra.active, true) = true
    ) c
    cross join generate_series(v_start, _end, interval '1 day') g
   where extract(dow from g)::int = _day
     and (g::date - c.anchor) >= 0
     and ((g::date - c.anchor) % c.iv) = 0
     and (c.end_date is null or g::date <= c.end_date);

  -- Already this assignment's occurrence: a live row on its own key, or an
  -- orphan (b) is about to adopt into it. Not a collision, just nothing to do.
  update _rrd_gen x set action = 'exists'
   where exists (
           select 1 from public.visits v
            where v.company_id = v_company
              and v.route_assignment_id = x.assignment_id
              and v.scheduled_date = x.sched
              and not exists (select 1 from _rrd_stale s where s.id = v.id))
      or exists (
           select 1 from _rrd_link l
            where l.ra_id = x.assignment_id and l.sched = x.sched);

  -- The pool is already live that day on something this rebuild is not entitled
  -- to move: another technician's stop, completed work, a job-bound visit's
  -- neighbour. visits_one_live_per_property_date would reject the insert, so the
  -- date is left alone and named in `blocked` instead of aborting the run.
  update _rrd_gen x
     set action = 'blocked', block_reason = 'pool already has a live visit that day'
   where x.action = 'create'
     and exists (
       select 1 from public.visits v
        where v.company_id = v_company
          and v.property_id = x.property_id
          and v.scheduled_date = x.sched
          and v.status <> 'cancelled'::visit_status
          and v.job_id is null
          and not exists (select 1 from _rrd_stale s where s.id = v.id));

  select count(*) filter (where action = 'create'),
         count(*) filter (where action = 'blocked')
    into v_created, v_blocked
    from _rrd_gen;

  if _dry_run then
    return jsonb_build_object(
      'dry_run', true, 'agent_id', _agent, 'day_of_week', _day,
      'start_date', v_start, 'end_date', _end,
      'active_stops', v_active_stops, 'protected_visits', v_protected,
      'stale_visits', v_stale, 'visits_to_create', v_created,
      'visits_to_relink', v_relinked,
      'blocked_visits', v_blocked,
      'blocked', coalesce(
        (select jsonb_agg(distinct jsonb_build_object('property_id', x.property_id, 'reason', x.block_reason))
           from _rrd_gen x where x.action = 'blocked'), '[]'::jsonb));
  end if;

  -- 1. remove stale scheduled visits
  delete from public.visits v using _rrd_stale s where v.id = s.id and v.company_id = v_company;
  get diagnostics v_stale = row_count;

  -- 2. adopt orphaned scheduled visits into their live assignment
  update public.visits v
     set route_assignment_id = l.ra_id, route_order = l.ord
    from _rrd_link l where v.id = l.visit_id and v.company_id = v_company;
  get diagnostics v_relinked = row_count;

  -- 3. regenerate the rest of the cadence. See the header for why the conflict
  --    clause is untargeted rather than keyed on the assignment index.
  insert into public.visits
    (company_id, route_assignment_id, property_id, agent_id, scheduled_date,
     visit_type, route_order, status)
  select v_company, x.assignment_id, x.property_id, _agent, x.sched,
         'recurring'::visit_type, x.ord, 'scheduled'::visit_status
    from _rrd_gen x
   where x.action = 'create'
  on conflict do nothing;
  get diagnostics v_created = row_count;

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
    'visits_relinked', v_relinked, 'orders_synced', v_synced,
    'blocked_visits', v_blocked,
    'blocked', coalesce(
      (select jsonb_agg(distinct jsonb_build_object('property_id', x.property_id, 'reason', x.block_reason))
         from _rrd_gen x where x.action = 'blocked'), '[]'::jsonb));
end;
$function$;
