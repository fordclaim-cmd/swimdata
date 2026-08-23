CREATE OR REPLACE FUNCTION public.unassign_route_day(_agent uuid, _day integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT array_agg(id) INTO v_ids
    FROM public.route_assignments
   WHERE agent_id = _agent
     AND day_of_week = _day
     AND COALESCE(active, true) = true
     AND (end_date IS NULL OR end_date >= CURRENT_DATE);

  IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  DELETE FROM public.visits
   WHERE route_assignment_id = ANY(v_ids)
     AND status = 'scheduled'
     AND scheduled_date > CURRENT_DATE;

  UPDATE public.route_assignments
     SET agent_id = NULL, updated_at = now(), updated_by = auth.uid()
   WHERE id = ANY(v_ids);

  RETURN array_length(v_ids, 1);
END;
$function$;