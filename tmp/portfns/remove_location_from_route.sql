CREATE OR REPLACE FUNCTION public.remove_location_from_route(_location_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted int := 0;
  v_label text;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Only admins and managers can repair routes';
  END IF;

  SELECT name INTO v_label FROM public.locations WHERE id = _location_id;

  UPDATE public.route_assignments
     SET active = false,
         end_date = COALESCE(end_date, CURRENT_DATE),
         updated_at = now()
   WHERE location_id = _location_id AND active;

  DELETE FROM public.visits
   WHERE location_id = _location_id
     AND scheduled_date >= CURRENT_DATE
     AND status = 'scheduled';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO public.route_change_log
    (location_id, location_label, action, source, actor_id, details)
  VALUES
    (_location_id, v_label, 'removed_from_route', 'route_sync_repair', auth.uid(),
     jsonb_build_object('visits_deleted', v_deleted));

  RETURN v_deleted;
END;
$$;