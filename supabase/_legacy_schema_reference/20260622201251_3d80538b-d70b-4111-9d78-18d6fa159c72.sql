
-- Trigger function: keep route_assignments in sync with locations
CREATE OR REPLACE FUNCTION public.sync_location_route_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_next_order int;
  v_existing_count int;
  v_existing_id uuid;
BEGIN
  -- Case A: location should NOT be on any route
  --   (archived, not monthly, no tech, or no day)
  IF COALESCE(NEW.active, true) = false
     OR COALESCE(NEW.monthly_service_client, false) = false
     OR NEW.assigned_agent_id IS NULL
     OR NEW.day_of_week IS NULL THEN
    DELETE FROM public.route_assignments WHERE location_id = NEW.id;
    RETURN NEW;
  END IF;

  -- Case B: a matching active row already exists -> nothing to do
  IF EXISTS (
    SELECT 1 FROM public.route_assignments
    WHERE location_id = NEW.id
      AND agent_id = NEW.assigned_agent_id
      AND day_of_week = NEW.day_of_week
      AND COALESCE(active, true) = true
  ) THEN
    RETURN NEW;
  END IF;

  -- Case C: exactly one active assignment exists -> update it in place
  SELECT COUNT(*), MIN(id)
    INTO v_existing_count, v_existing_id
    FROM public.route_assignments
    WHERE location_id = NEW.id
      AND COALESCE(active, true) = true;

  IF v_existing_count = 1 THEN
    UPDATE public.route_assignments
       SET agent_id = NEW.assigned_agent_id,
           day_of_week = NEW.day_of_week,
           updated_at = now()
     WHERE id = v_existing_id;
    RETURN NEW;
  END IF;

  -- Case D: 0 (or 2+) existing - insert a new one at the end of that day's route
  SELECT COALESCE(MAX(route_order), -1) + 1
    INTO v_next_order
    FROM public.route_assignments
   WHERE agent_id = NEW.assigned_agent_id
     AND day_of_week = NEW.day_of_week
     AND COALESCE(active, true) = true;

  INSERT INTO public.route_assignments
    (location_id, agent_id, day_of_week, visit_frequency, route_order, active)
  VALUES
    (NEW.id, NEW.assigned_agent_id, NEW.day_of_week,
     COALESCE(NEW.visit_frequency, 'weekly_maintenance'::visit_type),
     v_next_order, true);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_location_route_assignment ON public.locations;
CREATE TRIGGER trg_sync_location_route_assignment
AFTER INSERT OR UPDATE OF assigned_agent_id, day_of_week, monthly_service_client, active, visit_frequency
ON public.locations
FOR EACH ROW
EXECUTE FUNCTION public.sync_location_route_assignment();

-- One-time backfill: add missing route_assignments for active monthly pools
WITH eligible AS (
  SELECT l.id AS location_id,
         l.assigned_agent_id,
         l.day_of_week,
         COALESCE(l.visit_frequency, 'weekly_maintenance'::visit_type) AS vf
  FROM public.locations l
  WHERE l.active = true
    AND l.monthly_service_client = true
    AND l.assigned_agent_id IS NOT NULL
    AND l.day_of_week IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.route_assignments ra
       WHERE ra.location_id = l.id
         AND COALESCE(ra.active, true) = true
    )
), numbered AS (
  SELECT e.*,
    (SELECT COALESCE(MAX(ra.route_order), -1)
       FROM public.route_assignments ra
       WHERE ra.agent_id = e.assigned_agent_id
         AND ra.day_of_week = e.day_of_week
         AND COALESCE(ra.active, true) = true)
    + ROW_NUMBER() OVER (PARTITION BY e.assigned_agent_id, e.day_of_week ORDER BY e.location_id) AS new_order
  FROM eligible e
)
INSERT INTO public.route_assignments
  (location_id, agent_id, day_of_week, visit_frequency, route_order, active)
SELECT location_id, assigned_agent_id, day_of_week, vf, new_order, true
FROM numbered;
