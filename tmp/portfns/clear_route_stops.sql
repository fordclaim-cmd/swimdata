CREATE OR REPLACE FUNCTION public.clear_route_stops(_agent uuid, _day integer, _ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_today date := CURRENT_DATE;
  v_count integer := 0;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin'::app_role)
          OR public.has_role(auth.uid(), 'manager'::app_role)) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF _agent IS NULL OR _day IS NULL OR _ids IS NULL OR array_length(_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_agent::text || ':' || _day::text, 42));

  WITH target AS (
    SELECT a.id
    FROM public.route_assignments a
    WHERE a.id = ANY(_ids)
      AND a.agent_id = _agent
      AND a.day_of_week = _day
      AND COALESCE(a.active, true) = true
  ), del AS (
    DELETE FROM public.visits v
    USING target t
    WHERE v.route_assignment_id = t.id
      AND v.status = 'scheduled'::visit_status
      AND v.scheduled_date >= v_today
    RETURNING 1
  ), upd AS (
    UPDATE public.route_assignments a
       SET active = false,
           end_date = v_today,
           updated_at = now(),
           updated_by = COALESCE(auth.uid(), a.updated_by)
      FROM target t
     WHERE a.id = t.id
    RETURNING a.id
  )
  SELECT COUNT(*) INTO v_count FROM upd;

  RETURN v_count;
END;
$$;