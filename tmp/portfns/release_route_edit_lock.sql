CREATE OR REPLACE FUNCTION public.release_route_edit_lock(_agent uuid, _day integer)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  DELETE FROM public.route_edit_locks WHERE agent_id = _agent AND day_of_week = _day;
$$;