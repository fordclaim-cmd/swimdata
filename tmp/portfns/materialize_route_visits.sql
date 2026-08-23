CREATE OR REPLACE FUNCTION public.materialize_route_visits(days_ahead integer DEFAULT 14)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  inserted_count int := 0;
BEGIN
  WITH cadence AS (
    SELECT ra.id, ra.location_id, ra.agent_id, ra.day_of_week,
           ra.visit_frequency, ra.route_order, ra.end_date,
           ra.created_by AS ra_created_by,
           (COALESCE(ra.anchor_date, ra.created_at::date)
             + ((ra.day_of_week - EXTRACT(DOW FROM COALESCE(ra.anchor_date, ra.created_at::date))::int + 7) % 7)
           ) AS anchor,
           CASE ra.visit_frequency::text
             WHEN 'biweekly_maintenance'  THEN 14
             WHEN 'triweekly_maintenance' THEN 21
             ELSE 7
           END AS iv
      FROM public.route_assignments ra
     WHERE COALESCE(ra.active, true) = true
       AND ra.agent_id IS NOT NULL
       AND ra.day_of_week IS NOT NULL
  ),
  dates AS (
    SELECT c.*, d::date AS sched
      FROM cadence c,
           generate_series(CURRENT_DATE, CURRENT_DATE + days_ahead, interval '1 day') AS d
     WHERE EXTRACT(DOW FROM d)::int = c.day_of_week
       AND (d::date - c.anchor) >= 0
       AND ((d::date - c.anchor) % c.iv) = 0
       AND (c.end_date IS NULL OR d::date <= c.end_date)
  ),
  ins AS (
    INSERT INTO public.visits
      (route_assignment_id, location_id, agent_id, scheduled_date,
       visit_type, route_order, status, created_by, updated_by)
    SELECT id, location_id, agent_id, sched,
           visit_frequency, route_order, 'scheduled',
           COALESCE(ra_created_by, auth.uid()), COALESCE(ra_created_by, auth.uid())
      FROM dates
    ON CONFLICT (route_assignment_id, scheduled_date) DO NOTHING
    RETURNING 1
  )
  SELECT COUNT(*) INTO inserted_count FROM ins;
  RETURN inserted_count;
END;
$function$;