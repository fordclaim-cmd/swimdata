CREATE OR REPLACE FUNCTION public.move_route_day(
  _agent uuid,
  _from_day integer,
  _to_day integer,
  _from_date date,
  _mode text DEFAULT 'permanent',
  _dry_run boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_date date;
  v_delta int;
  v_stops int := 0;
  v_visits_moved int := 0;
  v_visits_created int := 0;
  v_visits_removed int := 0;
  v_conflicts int := 0;
  v_protected int := 0;
  v_base_order int := 0;
  v_uid uuid := auth.uid();
BEGIN
  IF NOT (public.has_role(v_uid, 'admin') OR public.has_role(v_uid, 'manager')) THEN
    RAISE EXCEPTION 'Not authorized to move routes';
  END IF;
  IF _agent IS NULL OR _from_day IS NULL OR _to_day IS NULL OR _from_date IS NULL THEN
    RAISE EXCEPTION 'agent, from day, to day and start date are required';
  END IF;
  IF _from_day = _to_day THEN
    RAISE EXCEPTION 'Source and target day must be different';
  END IF;
  IF _mode NOT IN ('once','permanent') THEN
    RAISE EXCEPTION 'mode must be once or permanent';
  END IF;
  IF EXTRACT(DOW FROM _from_date)::int <> _from_day THEN
    RAISE EXCEPTION 'Start date does not fall on the source weekday';
  END IF;
  IF _from_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'Cannot move stops in the past';
  END IF;

  v_delta := _to_day - _from_day;
  v_target_date := _from_date + v_delta;
  IF v_target_date < CURRENT_DATE THEN
    v_target_date := v_target_date + 7;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(_agent::text || ':' || LEAST(_from_day,_to_day)::text));
  PERFORM pg_advisory_xact_lock(hashtext(_agent::text || ':' || GREATEST(_from_day,_to_day)::text));

  SELECT COALESCE(MAX(ra.route_order), 0) INTO v_base_order
    FROM public.route_assignments ra
   WHERE ra.agent_id = _agent
     AND ra.day_of_week = _to_day
     AND COALESCE(ra.active, true) = true
     AND (ra.end_date IS NULL OR ra.end_date >= _from_date);

  -- Completed / skipped work on the source date is never touched.
  SELECT count(*) INTO v_protected
    FROM public.visits v
   WHERE v.agent_id = _agent
     AND v.scheduled_date = _from_date
     AND v.status <> 'scheduled';

  IF _mode = 'once' THEN
    SELECT count(*) INTO v_visits_moved
      FROM public.visits v
     WHERE v.agent_id = _agent
       AND v.scheduled_date = _from_date
       AND v.status = 'scheduled'
       AND NOT EXISTS (
         SELECT 1 FROM public.visits x
          WHERE x.agent_id = _agent
            AND x.location_id = v.location_id
            AND x.scheduled_date = v_target_date
       );

    SELECT count(*) INTO v_conflicts
      FROM public.visits v
     WHERE v.agent_id = _agent
       AND v.scheduled_date = _from_date
       AND v.status = 'scheduled'
       AND EXISTS (
         SELECT 1 FROM public.visits x
          WHERE x.agent_id = _agent
            AND x.location_id = v.location_id
            AND x.scheduled_date = v_target_date
       );

    IF NOT _dry_run THEN
      WITH movable AS (
        SELECT v.id,
               row_number() OVER (ORDER BY v.route_order NULLS LAST, v.id) AS rn
          FROM public.visits v
         WHERE v.agent_id = _agent
           AND v.scheduled_date = _from_date
           AND v.status = 'scheduled'
           AND NOT EXISTS (
             SELECT 1 FROM public.visits x
              WHERE x.agent_id = _agent
                AND x.location_id = v.location_id
                AND x.scheduled_date = v_target_date
           )
      )
      UPDATE public.visits v
         SET scheduled_date = v_target_date,
             route_order = (SELECT COALESCE(MAX(v2.route_order),0)
                              FROM public.visits v2
                             WHERE v2.agent_id = _agent
                               AND v2.scheduled_date = v_target_date) + m.rn,
             updated_by = COALESCE(v_uid, v.updated_by)
        FROM movable m
       WHERE v.id = m.id;
    END IF;

    RETURN jsonb_build_object(
      'dry_run', _dry_run, 'mode', 'once',
      'from_date', _from_date, 'target_date', v_target_date,
      'visits_moved', v_visits_moved, 'conflicts', v_conflicts,
      'protected_visits', v_protected
    );
  END IF;

  -- ---------- permanent ----------
  CREATE TEMP TABLE _mv (id uuid, location_id uuid, visit_frequency text, iv int, rn int)
    ON COMMIT DROP;

  INSERT INTO _mv (id, location_id, visit_frequency, iv, rn)
  SELECT ra.id, ra.location_id, ra.visit_frequency::text,
         CASE ra.visit_frequency::text
           WHEN 'biweekly_maintenance' THEN 14
           WHEN 'triweekly_maintenance' THEN 21
           ELSE 7 END,
         row_number() OVER (ORDER BY ra.route_order NULLS LAST, ra.id)
    FROM public.route_assignments ra
   WHERE ra.agent_id = _agent
     AND ra.day_of_week = _from_day
     AND COALESCE(ra.active, true) = true
     AND (ra.end_date IS NULL OR ra.end_date >= _from_date);

  SELECT count(*) INTO v_stops FROM _mv;

  SELECT count(*) INTO v_visits_removed
    FROM public.visits v
   WHERE v.status = 'scheduled'
     AND v.scheduled_date >= _from_date
     AND v.route_assignment_id IN (SELECT id FROM _mv);

  IF _dry_run THEN
    RETURN jsonb_build_object(
      'dry_run', true, 'mode', 'permanent',
      'from_date', _from_date, 'target_date', v_target_date,
      'stops', v_stops,
      'existing_target_stops', v_base_order,
      'future_visits_rescheduled', v_visits_removed,
      'protected_visits', v_protected
    );
  END IF;

  DELETE FROM public.visits v
   WHERE v.status = 'scheduled'
     AND v.scheduled_date >= _from_date
     AND v.route_assignment_id IN (SELECT id FROM _mv);

  UPDATE public.route_assignments ra
     SET day_of_week = _to_day,
         anchor_date = v_target_date,
         route_order = v_base_order + m.rn,
         updated_at = now(),
         updated_by = COALESCE(v_uid, ra.updated_by)
    FROM _mv m
   WHERE ra.id = m.id;

  UPDATE public.locations l
     SET day_of_week = _to_day
    FROM _mv m
   WHERE l.id = m.location_id
     AND l.assigned_agent_id = _agent;

  WITH gen AS (
    SELECT m.id, m.location_id, m.visit_frequency, v_base_order + m.rn AS ord,
           (v_target_date + (g * m.iv))::date AS sched
      FROM _mv m
      CROSS JOIN generate_series(0, 51) g
  ),
  eligible AS (
    SELECT gen.* FROM gen
      JOIN public.route_assignments ra ON ra.id = gen.id
     WHERE (ra.end_date IS NULL OR gen.sched <= ra.end_date)
       AND gen.sched <= CURRENT_DATE + 400
       AND NOT EXISTS (
         SELECT 1 FROM public.visits x
          WHERE x.agent_id = _agent
            AND x.location_id = gen.location_id
            AND x.scheduled_date = gen.sched
       )
  ),
  ins AS (
    INSERT INTO public.visits
      (route_assignment_id, location_id, agent_id, scheduled_date,
       visit_type, route_order, status, created_by, updated_by)
    SELECT id, location_id, _agent, sched, visit_frequency::visit_type, ord, 'scheduled', v_uid, v_uid
      FROM eligible
    ON CONFLICT (route_assignment_id, scheduled_date) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_visits_created FROM ins;

  RETURN jsonb_build_object(
    'dry_run', false, 'mode', 'permanent',
    'from_date', _from_date, 'target_date', v_target_date,
    'stops', v_stops,
    'existing_target_stops', v_base_order,
    'visits_removed', v_visits_removed,
    'visits_created', v_visits_created,
    'protected_visits', v_protected
  );
END;
$$;

REVOKE ALL ON FUNCTION public.move_route_day(uuid, integer, integer, date, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.move_route_day(uuid, integer, integer, date, text, boolean) TO authenticated;