CREATE OR REPLACE FUNCTION public.swap_route_day_techs(_agent_a uuid, _day_a integer, _agent_b uuid, _day_b integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_a uuid[];
  v_b uuid[];
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT array_agg(id) INTO v_a FROM public.route_assignments
   WHERE agent_id IS NOT DISTINCT FROM _agent_a AND day_of_week = _day_a
     AND COALESCE(active, true) = true AND (end_date IS NULL OR end_date >= CURRENT_DATE);
  SELECT array_agg(id) INTO v_b FROM public.route_assignments
   WHERE agent_id IS NOT DISTINCT FROM _agent_b AND day_of_week = _day_b
     AND COALESCE(active, true) = true AND (end_date IS NULL OR end_date >= CURRENT_DATE);

  IF v_a IS NOT NULL THEN
    UPDATE public.route_assignments SET agent_id = _agent_b, updated_at = now(), updated_by = auth.uid()
     WHERE id = ANY(v_a);
    UPDATE public.visits SET agent_id = _agent_b, updated_by = auth.uid()
     WHERE route_assignment_id = ANY(v_a) AND status = 'scheduled' AND scheduled_date > CURRENT_DATE;
  END IF;

  IF v_b IS NOT NULL THEN
    UPDATE public.route_assignments SET agent_id = _agent_a, updated_at = now(), updated_by = auth.uid()
     WHERE id = ANY(v_b);
    UPDATE public.visits SET agent_id = _agent_a, updated_by = auth.uid()
     WHERE route_assignment_id = ANY(v_b) AND status = 'scheduled' AND scheduled_date > CURRENT_DATE;
  END IF;

  RETURN jsonb_build_object(
    'moved_a', COALESCE(array_length(v_a, 1), 0),
    'moved_b', COALESCE(array_length(v_b, 1), 0)
  );
END;
$function$;