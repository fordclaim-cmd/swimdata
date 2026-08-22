CREATE OR REPLACE FUNCTION public.rebuild_route_day(
  _agent uuid,
  _day integer,
  _start date,
  _end date,
  _dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start date := GREATEST(_start, CURRENT_DATE);
  v_active_stops int := 0;
  v_protected int := 0;
  v_stale int := 0;
  v_created int := 0;
  v_relinked int := 0;
  v_synced int := 0;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Not authorized to rebuild routes';
  END IF;
  IF _agent IS NULL OR _day IS NULL OR _start IS NULL OR _end IS NULL THEN
    RAISE EXCEPTION 'agent, day, start and end are required';
  END IF;
  IF _end < v_start THEN
    RAISE EXCEPTION 'End date must be on or after today and on or after the start date';
  END IF;
  IF (_end - v_start) > 400 THEN
    RAISE EXCEPTION 'Date range too large (max 400 days)';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(_agent::text || ':' || _day::text));

  SELECT count(*) INTO v_active_stops
    FROM public.route_assignments ra
   WHERE ra.agent_id = _agent
     AND ra.day_of_week = _day
     AND COALESCE(ra.active, true) = true
     AND (ra.end_date IS NULL OR ra.end_date >= v_start);

  -- Visits that must never be touched
  SELECT count(*) INTO v_protected
    FROM public.visits v
   WHERE v.agent_id = _agent
     AND v.scheduled_date BETWEEN v_start AND _end
     AND EXTRACT(DOW FROM v.scheduled_date)::int = _day
     AND v.status <> 'scheduled';

  -- Stale scheduled visits: no assignment, or assignment no longer active/valid
  WITH stale AS (
    SELECT v.id
      FROM public.visits v
      LEFT JOIN public.route_assignments ra ON ra.id = v.route_assignment_id
     WHERE v.agent_id = _agent
       AND v.scheduled_date BETWEEN v_start AND _end
       AND EXTRACT(DOW FROM v.scheduled_date)::int = _day
       AND v.status = 'scheduled'
       AND (
         v.route_assignment_id IS NULL
         OR ra.id IS NULL
         OR COALESCE(ra.active, true) = false
         OR ra.agent_id IS DISTINCT FROM _agent
         OR ra.day_of_week IS DISTINCT FROM _day
         OR (ra.end_date IS NOT NULL AND ra.end_date < v.scheduled_date)
       )
       -- keep it if it can be relinked to a live assignment for the same pool
       AND NOT EXISTS (
         SELECT 1 FROM public.route_assignments r2
          WHERE r2.location_id = v.location_id
            AND r2.agent_id = _agent
            AND r2.day_of_week = _day
            AND COALESCE(r2.active, true) = true
            AND (r2.end_date IS NULL OR r2.end_date >= v.scheduled_date)
       )
  )
  SELECT count(*) INTO v_stale FROM stale;

  IF _dry_run THEN
    -- Estimate how many visits the cadence would create
    WITH cadence AS (
      SELECT ra.id, ra.location_id, ra.visit_frequency, ra.route_order, ra.end_date,
             (COALESCE(ra.anchor_date, ra.created_at::date)
               + ((_day - EXTRACT(DOW FROM COALESCE(ra.anchor_date, ra.created_at::date))::int + 7) % 7)) AS anchor,
             CASE ra.visit_frequency::text
               WHEN 'biweekly_maintenance'  THEN 14
               WHEN 'triweekly_maintenance' THEN 21
               ELSE 7 END AS iv
        FROM public.route_assignments ra
       WHERE ra.agent_id = _agent AND ra.day_of_week = _day
         AND COALESCE(ra.active, true) = true
    ),
    d AS (
      SELECT c.*, g::date AS sched
        FROM cadence c, generate_series(v_start, _end, interval '1 day') g
       WHERE EXTRACT(DOW FROM g)::int = _day
         AND (g::date - c.anchor) >= 0
         AND ((g::date - c.anchor) % c.iv) = 0
         AND (c.end_date IS NULL OR g::date <= c.end_date)
    )
    SELECT count(*) INTO v_created
      FROM d
     WHERE NOT EXISTS (
       SELECT 1 FROM public.visits v
        WHERE v.route_assignment_id = d.id AND v.scheduled_date = d.sched
     );

    RETURN jsonb_build_object(
      'dry_run', true, 'agent_id', _agent, 'day_of_week', _day,
      'start_date', v_start, 'end_date', _end,
      'active_stops', v_active_stops, 'protected_visits', v_protected,
      'stale_visits', v_stale, 'visits_to_create', v_created
    );
  END IF;

  -- 1. Remove stale scheduled visits
  WITH stale AS (
    SELECT v.id
      FROM public.visits v
      LEFT JOIN public.route_assignments ra ON ra.id = v.route_assignment_id
     WHERE v.agent_id = _agent
       AND v.scheduled_date BETWEEN v_start AND _end
       AND EXTRACT(DOW FROM v.scheduled_date)::int = _day
       AND v.status = 'scheduled'
       AND (
         v.route_assignment_id IS NULL OR ra.id IS NULL
         OR COALESCE(ra.active, true) = false
         OR ra.agent_id IS DISTINCT FROM _agent
         OR ra.day_of_week IS DISTINCT FROM _day
         OR (ra.end_date IS NOT NULL AND ra.end_date < v.scheduled_date)
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.route_assignments r2
          WHERE r2.location_id = v.location_id AND r2.agent_id = _agent
            AND r2.day_of_week = _day AND COALESCE(r2.active, true) = true
            AND (r2.end_date IS NULL OR r2.end_date >= v.scheduled_date)
       )
  )
  DELETE FROM public.visits v USING stale s WHERE v.id = s.id;
  GET DIAGNOSTICS v_stale = ROW_COUNT;

  -- 2. Regenerate from cadence
  WITH cadence AS (
    SELECT ra.id, ra.location_id, ra.visit_frequency, ra.route_order, ra.end_date, ra.created_by,
           (COALESCE(ra.anchor_date, ra.created_at::date)
             + ((_day - EXTRACT(DOW FROM COALESCE(ra.anchor_date, ra.created_at::date))::int + 7) % 7)) AS anchor,
           CASE ra.visit_frequency::text
             WHEN 'biweekly_maintenance'  THEN 14
             WHEN 'triweekly_maintenance' THEN 21
             ELSE 7 END AS iv
      FROM public.route_assignments ra
     WHERE ra.agent_id = _agent AND ra.day_of_week = _day
       AND COALESCE(ra.active, true) = true
  ),
  d AS (
    SELECT c.*, g::date AS sched
      FROM cadence c, generate_series(v_start, _end, interval '1 day') g
     WHERE EXTRACT(DOW FROM g)::int = _day
       AND (g::date - c.anchor) >= 0
       AND ((g::date - c.anchor) % c.iv) = 0
       AND (c.end_date IS NULL OR g::date <= c.end_date)
  ),
  ins AS (
    INSERT INTO public.visits
      (route_assignment_id, location_id, agent_id, scheduled_date, visit_type, route_order, status, created_by, updated_by)
    SELECT d.id, d.location_id, _agent, d.sched, d.visit_frequency, d.route_order, 'scheduled',
           COALESCE(d.created_by, auth.uid()), COALESCE(d.created_by, auth.uid())
      FROM d
    ON CONFLICT (route_assignment_id, scheduled_date) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_created FROM ins;

  -- 3. Relink orphaned scheduled visits to their live assignment
  WITH links AS (
    SELECT v.id AS visit_id, r2.id AS ra_id, r2.route_order
      FROM public.visits v
      JOIN public.route_assignments r2
        ON r2.location_id = v.location_id AND r2.agent_id = _agent
       AND r2.day_of_week = _day AND COALESCE(r2.active, true) = true
       AND (r2.end_date IS NULL OR r2.end_date >= v.scheduled_date)
     WHERE v.agent_id = _agent
       AND v.scheduled_date BETWEEN v_start AND _end
       AND EXTRACT(DOW FROM v.scheduled_date)::int = _day
       AND v.status = 'scheduled'
       AND (v.route_assignment_id IS NULL OR v.route_assignment_id IS DISTINCT FROM r2.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.visits v2
          WHERE v2.route_assignment_id = r2.id AND v2.scheduled_date = v.scheduled_date AND v2.id <> v.id
       )
  )
  UPDATE public.visits v
     SET route_assignment_id = l.ra_id, route_order = l.route_order, updated_by = auth.uid()
    FROM links l WHERE v.id = l.visit_id;
  GET DIAGNOSTICS v_relinked = ROW_COUNT;

  -- 4. Sync stop order from assignments
  UPDATE public.visits v
     SET route_order = ra.route_order, updated_by = auth.uid()
    FROM public.route_assignments ra
   WHERE ra.id = v.route_assignment_id
     AND v.agent_id = _agent
     AND v.scheduled_date BETWEEN v_start AND _end
     AND EXTRACT(DOW FROM v.scheduled_date)::int = _day
     AND v.status = 'scheduled'
     AND v.route_order IS DISTINCT FROM ra.route_order;
  GET DIAGNOSTICS v_synced = ROW_COUNT;

  RETURN jsonb_build_object(
    'dry_run', false, 'agent_id', _agent, 'day_of_week', _day,
    'start_date', v_start, 'end_date', _end,
    'active_stops', v_active_stops, 'protected_visits', v_protected,
    'stale_visits_removed', v_stale, 'visits_created', v_created,
    'visits_relinked', v_relinked, 'orders_synced', v_synced
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rebuild_route_day(uuid, integer, date, date, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rebuild_route_day(uuid, integer, date, date, boolean) TO authenticated, service_role;