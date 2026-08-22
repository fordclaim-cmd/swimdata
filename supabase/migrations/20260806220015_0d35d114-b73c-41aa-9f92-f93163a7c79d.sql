CREATE OR REPLACE FUNCTION public.sync_route_assignment_to_location()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_location_id uuid := COALESCE(NEW.location_id, OLD.location_id);
  v_agent_id uuid;
  v_day_of_week integer;
BEGIN
  SELECT ra.agent_id, ra.day_of_week
    INTO v_agent_id, v_day_of_week
    FROM public.route_assignments ra
   WHERE ra.location_id = v_location_id
     AND COALESCE(ra.active, true) = true
   ORDER BY ra.updated_at DESC, ra.created_at DESC
   LIMIT 1;

  IF FOUND THEN
    UPDATE public.locations
       SET assigned_agent_id = v_agent_id,
           day_of_week = v_day_of_week
     WHERE id = v_location_id
       AND (assigned_agent_id IS DISTINCT FROM v_agent_id
            OR day_of_week IS DISTINCT FROM v_day_of_week);
  ELSE
    UPDATE public.locations
       SET assigned_agent_id = NULL
     WHERE id = v_location_id
       AND assigned_agent_id IS NOT NULL;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_route_assignment_to_location ON public.route_assignments;
CREATE TRIGGER trg_sync_route_assignment_to_location
AFTER INSERT OR UPDATE OF agent_id, day_of_week, active OR DELETE
ON public.route_assignments
FOR EACH ROW
EXECUTE FUNCTION public.sync_route_assignment_to_location();

WITH canonical_routes AS (
  SELECT DISTINCT ON (ra.location_id)
         ra.location_id,
         ra.agent_id,
         ra.day_of_week
    FROM public.route_assignments ra
   WHERE COALESCE(ra.active, true) = true
   ORDER BY ra.location_id, ra.updated_at DESC, ra.created_at DESC
)
UPDATE public.locations l
   SET assigned_agent_id = cr.agent_id,
       day_of_week = cr.day_of_week
  FROM canonical_routes cr
 WHERE l.id = cr.location_id
   AND (l.assigned_agent_id IS DISTINCT FROM cr.agent_id
        OR l.day_of_week IS DISTINCT FROM cr.day_of_week);

UPDATE public.locations l
   SET assigned_agent_id = NULL
 WHERE l.assigned_agent_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1
       FROM public.route_assignments ra
      WHERE ra.location_id = l.id
        AND COALESCE(ra.active, true) = true
   );