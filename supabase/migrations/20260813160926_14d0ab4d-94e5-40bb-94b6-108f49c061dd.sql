DO $$
DECLARE _loc uuid := '4117d8e2-b031-4c46-8973-6b5152a88127';
        _agent uuid := '27dfe43d-61fc-4d25-87db-c224c0e5bcfb';
        _ra uuid;
BEGIN
  SELECT id INTO _ra FROM public.route_assignments
   WHERE location_id = _loc AND day_of_week = 3 AND active = true
     AND (end_date IS NULL OR end_date >= CURRENT_DATE)
   LIMIT 1;

  IF _ra IS NULL THEN
    INSERT INTO public.route_assignments
      (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
    VALUES (_loc, _agent, 3, 'weekly_maintenance', 10, true, DATE '2026-08-05', NULL)
    RETURNING id INTO _ra;
  END IF;

  UPDATE public.visits
     SET route_assignment_id = _ra
   WHERE location_id = _loc
     AND route_assignment_id IS NULL
     AND agent_id = _agent
     AND status = 'scheduled';
END $$;