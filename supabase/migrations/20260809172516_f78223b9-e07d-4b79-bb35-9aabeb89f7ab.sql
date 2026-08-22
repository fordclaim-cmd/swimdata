-- 1. Stops can live on a day with no technician
ALTER TABLE public.route_assignments ALTER COLUMN agent_id DROP NOT NULL;

-- 2. Location sync: unassigning a tech should leave stops on the day, not close them
CREATE OR REPLACE FUNCTION public.sync_location_route_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_next_order int;
  v_existing_count int;
  v_existing_id uuid;
BEGIN
  IF COALESCE(NEW.active, true) = false
     OR COALESCE(NEW.monthly_service_client, false) = false THEN
    UPDATE public.route_assignments
       SET active = false,
           end_date = COALESCE(end_date, CURRENT_DATE),
           updated_at = now()
     WHERE location_id = NEW.id
       AND COALESCE(active, true) = true;
    RETURN NEW;
  END IF;

  IF NEW.assigned_agent_id IS NULL THEN
    -- Keep the stop on its day, just detach the technician.
    UPDATE public.route_assignments
       SET agent_id = NULL,
           updated_at = now()
     WHERE location_id = NEW.id
       AND COALESCE(active, true) = true
       AND agent_id IS NOT NULL;
    RETURN NEW;
  END IF;

  IF NEW.day_of_week IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.route_assignments
    WHERE location_id = NEW.id
      AND agent_id = NEW.assigned_agent_id
      AND day_of_week = NEW.day_of_week
      AND COALESCE(active, true) = true
  ) THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_existing_count
    FROM public.route_assignments
    WHERE location_id = NEW.id
      AND COALESCE(active, true) = true;

  IF v_existing_count = 1 THEN
    SELECT id INTO v_existing_id
      FROM public.route_assignments
      WHERE location_id = NEW.id
        AND COALESCE(active, true) = true
      LIMIT 1;

    UPDATE public.route_assignments
       SET agent_id = NEW.assigned_agent_id,
           day_of_week = NEW.day_of_week,
           updated_at = now()
     WHERE id = v_existing_id;
    RETURN NEW;
  END IF;

  SELECT COALESCE(MAX(route_order), -1) + 1
    INTO v_next_order
    FROM public.route_assignments
   WHERE agent_id IS NOT DISTINCT FROM NEW.assigned_agent_id
     AND day_of_week = NEW.day_of_week
     AND COALESCE(active, true) = true;

  INSERT INTO public.route_assignments
    (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date)
  VALUES
    (NEW.id, NEW.assigned_agent_id, NEW.day_of_week,
     COALESCE(NEW.visit_frequency, 'weekly_maintenance'::visit_type),
     v_next_order, true, CURRENT_DATE);

  RETURN NEW;
END;
$function$;

-- 3. Clear the technician from one weekday (stops stay on the day)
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

-- 4. Assign a technician to the unassigned stops of a weekday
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

-- 5. Swap the technicians on two weekdays; the stops stay where they are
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

GRANT EXECUTE ON FUNCTION public.unassign_route_day(uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_route_day_tech(integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.swap_route_day_techs(uuid, integer, uuid, integer) TO authenticated;