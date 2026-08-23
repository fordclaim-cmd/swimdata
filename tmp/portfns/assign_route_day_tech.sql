CREATE OR REPLACE FUNCTION public.assign_route_day_tech(_day integer, _new_agent uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  UPDATE public.route_assignments
     SET agent_id = _new_agent, updated_at = now(), updated_by = auth.uid()
   WHERE agent_id IS NULL
     AND day_of_week = _day
     AND COALESCE(active, true) = true
     AND (end_date IS NULL OR end_date >= CURRENT_DATE);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;