CREATE OR REPLACE FUNCTION public.sync_assignment_from_visits(
  _location_id uuid,
  _agent_id uuid,
  _day integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ra_id uuid;
  v_prev_agent uuid;
  v_prev_day int;
  v_order int;
  v_label text;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Only admins and managers can repair routes';
  END IF;

  SELECT name INTO v_label FROM public.locations WHERE id = _location_id;

  SELECT id, agent_id, day_of_week
    INTO v_ra_id, v_prev_agent, v_prev_day
    FROM public.route_assignments
   WHERE location_id = _location_id AND active
   ORDER BY updated_at DESC, created_at DESC
   LIMIT 1;

  IF v_ra_id IS NULL THEN
    SELECT COALESCE(MAX(route_order), -1) + 1 INTO v_order
      FROM public.route_assignments
     WHERE agent_id IS NOT DISTINCT FROM _agent_id AND day_of_week = _day AND active;

    INSERT INTO public.route_assignments
      (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date)
    SELECT _location_id, _agent_id, _day,
           COALESCE(l.visit_frequency, 'weekly_maintenance'::visit_type),
           COALESCE(v_order, 0), true, CURRENT_DATE
      FROM public.locations l WHERE l.id = _location_id
    RETURNING id INTO v_ra_id;
  ELSE
    UPDATE public.route_assignments
       SET agent_id = _agent_id,
           day_of_week = _day,
           updated_at = now()
     WHERE id = v_ra_id;
  END IF;

  -- Point the upcoming visits at the (now correct) assignment.
  UPDATE public.visits
     SET route_assignment_id = v_ra_id
   WHERE location_id = _location_id
     AND agent_id = _agent_id
     AND scheduled_date >= CURRENT_DATE - 7
     AND status <> 'cancelled';

  INSERT INTO public.route_change_log
    (assignment_id, location_id, location_label, action, source, agent_id, previous_agent_id,
     day_of_week, previous_day_of_week, actor_id, details)
  VALUES
    (v_ra_id, _location_id, v_label, 'route_synced_from_visits', 'route_sync_repair',
     _agent_id, v_prev_agent, _day, v_prev_day, auth.uid(), '{}'::jsonb);

  RETURN v_ra_id;
END;
$$;