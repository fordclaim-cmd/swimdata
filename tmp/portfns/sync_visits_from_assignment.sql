CREATE OR REPLACE FUNCTION public.sync_visits_from_assignment(_location_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ra RECORD;
  v_updated int := 0;
  v_label text;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Only admins and managers can repair routes';
  END IF;

  SELECT name INTO v_label FROM public.locations WHERE id = _location_id;

  SELECT * INTO v_ra
    FROM public.route_assignments
   WHERE location_id = _location_id AND active
   ORDER BY updated_at DESC, created_at DESC
   LIMIT 1;

  IF v_ra.id IS NULL THEN
    RAISE EXCEPTION 'This pool has no active route assignment to sync from';
  END IF;

  UPDATE public.visits
     SET agent_id = v_ra.agent_id,
         route_assignment_id = v_ra.id
   WHERE location_id = _location_id
     AND scheduled_date >= CURRENT_DATE
     AND status = 'scheduled'
     AND (agent_id IS DISTINCT FROM v_ra.agent_id OR route_assignment_id IS DISTINCT FROM v_ra.id);
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  INSERT INTO public.route_change_log
    (assignment_id, location_id, location_label, action, source, agent_id,
     day_of_week, actor_id, details)
  VALUES
    (v_ra.id, _location_id, v_label, 'visits_synced_from_route', 'route_sync_repair',
     v_ra.agent_id, v_ra.day_of_week, auth.uid(), jsonb_build_object('visits_updated', v_updated));

  RETURN v_updated;
END;
$$;