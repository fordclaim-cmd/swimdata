
WITH dupes AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY route_assignment_id, scheduled_date
           ORDER BY created_at NULLS LAST, id
         ) rn
    FROM public.visits
   WHERE route_assignment_id IS NOT NULL
     AND status = 'scheduled'
)
DELETE FROM public.visits WHERE id IN (SELECT id FROM dupes WHERE rn > 1);

WITH dupes AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY agent_id, location_id, scheduled_date
           ORDER BY (route_assignment_id IS NOT NULL) DESC, created_at NULLS LAST, id
         ) rn
    FROM public.visits
   WHERE status = 'scheduled'
)
DELETE FROM public.visits WHERE id IN (SELECT id FROM dupes WHERE rn > 1);

DELETE FROM public.visits v
 WHERE v.status = 'scheduled'
   AND v.scheduled_date >= CURRENT_DATE
   AND NOT EXISTS (
     SELECT 1 FROM public.route_assignments ra
      WHERE ra.location_id = v.location_id
        AND ra.agent_id = v.agent_id
        AND COALESCE(ra.active, true) = true
        AND ra.day_of_week = EXTRACT(DOW FROM v.scheduled_date)::int
   );

CREATE UNIQUE INDEX IF NOT EXISTS visits_unique_assignment_date_scheduled
  ON public.visits (route_assignment_id, scheduled_date)
  WHERE route_assignment_id IS NOT NULL AND status = 'scheduled';

CREATE UNIQUE INDEX IF NOT EXISTS visits_unique_agent_location_date_scheduled
  ON public.visits (agent_id, location_id, scheduled_date)
  WHERE status = 'scheduled';

WITH single_ra AS (
  SELECT location_id,
         (array_agg(day_of_week))[1] AS day_of_week,
         (array_agg(agent_id))[1]    AS agent_id
    FROM public.route_assignments
   WHERE COALESCE(active, true) = true
   GROUP BY location_id
   HAVING COUNT(*) = 1
)
UPDATE public.locations l
   SET day_of_week = s.day_of_week,
       assigned_agent_id = s.agent_id
  FROM single_ra s
 WHERE l.id = s.location_id
   AND (l.day_of_week IS DISTINCT FROM s.day_of_week
     OR l.assigned_agent_id IS DISTINCT FROM s.agent_id);
