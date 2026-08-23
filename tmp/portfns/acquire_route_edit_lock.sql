CREATE OR REPLACE FUNCTION public.acquire_route_edit_lock(_agent uuid, _day integer, _user uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_ok boolean := false;
BEGIN
  DELETE FROM public.route_edit_locks
   WHERE agent_id = _agent AND day_of_week = _day
     AND locked_at < now() - interval '30 seconds';

  INSERT INTO public.route_edit_locks (agent_id, day_of_week, locked_by)
  VALUES (_agent, _day, _user)
  ON CONFLICT (agent_id, day_of_week) DO NOTHING;

  GET DIAGNOSTICS v_ok = ROW_COUNT;
  RETURN v_ok;
END;
$$;