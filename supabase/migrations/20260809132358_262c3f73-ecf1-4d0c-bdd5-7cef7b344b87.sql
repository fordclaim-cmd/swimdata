CREATE OR REPLACE FUNCTION public.sync_location_route_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  v_next_order int;
  v_existing_count int;
  v_existing_id uuid;
BEGIN
  IF COALESCE(NEW.active, true) = false
     OR COALESCE(NEW.monthly_service_client, false) = false
     OR NEW.assigned_agent_id IS NULL
     OR NEW.day_of_week IS NULL THEN
    -- Close out route stops instead of hard-deleting them, so history and
    -- visit links survive (previously this DELETEd the rows).
    UPDATE public.route_assignments
       SET active = false,
           end_date = COALESCE(end_date, CURRENT_DATE),
           updated_at = now()
     WHERE location_id = NEW.id
       AND COALESCE(active, true) = true;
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
   WHERE agent_id = NEW.assigned_agent_id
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
$$;