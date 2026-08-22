DROP FUNCTION IF EXISTS public.route_sync_issues();

CREATE FUNCTION public.route_sync_issues()
RETURNS TABLE (
  location_id uuid,
  location_name text,
  customer_name text,
  location_active boolean,
  visit_agent_id uuid,
  visit_agent_name text,
  visit_count integer,
  visit_days integer[],
  next_visit_date date,
  assignment_id uuid,
  assignment_agent_id uuid,
  assignment_agent_name text,
  assignment_day integer,
  reason text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH w AS (
    SELECT v.*
    FROM public.visits v
    WHERE v.scheduled_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 28
      AND v.status <> 'cancelled'
      AND v.job_id IS NULL
  ),
  fut AS (
    -- Ignore this week: a one-off cover day is not route drift.
    SELECT * FROM w WHERE scheduled_date >= CURRENT_DATE + 7 AND agent_id IS NOT NULL
  ),
  agg AS (
    SELECT f.location_id,
           COUNT(*)::int AS visit_count,
           COUNT(DISTINCT f.agent_id)::int AS agent_count,
           (ARRAY_AGG(DISTINCT f.agent_id))[1] AS agent_id,
           ARRAY_AGG(DISTINCT EXTRACT(DOW FROM f.scheduled_date)::int) AS visit_days,
           MIN(f.scheduled_date) AS next_visit_date
    FROM fut f
    GROUP BY f.location_id
  ),
  inactive AS (
    SELECT w.location_id,
           COUNT(*)::int AS visit_count,
           (ARRAY_AGG(DISTINCT w.agent_id))[1] AS agent_id,
           ARRAY_AGG(DISTINCT EXTRACT(DOW FROM w.scheduled_date)::int) AS visit_days,
           MIN(w.scheduled_date) AS next_visit_date
    FROM w
    JOIN public.locations l ON l.id = w.location_id
    WHERE COALESCE(l.active, false) = false
    GROUP BY w.location_id
  ),
  candidates AS (
    SELECT a.location_id, a.visit_count, a.agent_count, a.agent_id, a.visit_days, a.next_visit_date
    FROM agg a
    UNION ALL
    SELECT i.location_id, i.visit_count, 1, i.agent_id, i.visit_days, i.next_visit_date
    FROM inactive i
    WHERE NOT EXISTS (SELECT 1 FROM agg a2 WHERE a2.location_id = i.location_id)
  ),
  joined AS (
    SELECT c.*, l.name AS loc_name, COALESCE(l.active, false) AS loc_active,
           cu.name AS cust_name,
           ra.id AS ra_id, ra.agent_id AS ra_agent, ra.day_of_week AS ra_day
    FROM candidates c
    JOIN public.locations l ON l.id = c.location_id
    LEFT JOIN public.customers cu ON cu.id = l.customer_id
    LEFT JOIN LATERAL (
      SELECT r.* FROM public.route_assignments r
      WHERE r.location_id = c.location_id AND r.active
      ORDER BY r.updated_at DESC, r.created_at DESC LIMIT 1
    ) ra ON true
  )
  SELECT j.location_id, j.loc_name, j.cust_name, j.loc_active,
         j.agent_id, vp.full_name, j.visit_count, j.visit_days, j.next_visit_date,
         j.ra_id, j.ra_agent, ap.full_name, j.ra_day,
         CASE
           WHEN j.loc_active = false THEN 'inactive_pool'
           WHEN j.ra_id IS NULL THEN 'no_assignment'
           WHEN j.agent_count > 1 THEN 'mixed_coverage'
           WHEN j.ra_agent IS NULL THEN 'no_tech'
           ELSE 'different_tech'
         END
  FROM joined j
  LEFT JOIN public.profiles vp ON vp.user_id = j.agent_id
  LEFT JOIN public.profiles ap ON ap.user_id = j.ra_agent
  WHERE (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'))
    AND (
      j.loc_active = false
      OR j.ra_id IS NULL
      OR j.agent_count > 1
      OR j.ra_agent IS DISTINCT FROM j.agent_id
    )
  ORDER BY j.loc_active, vp.full_name NULLS LAST, j.loc_name;
$$;

REVOKE ALL ON FUNCTION public.route_sync_issues() FROM public;
GRANT EXECUTE ON FUNCTION public.route_sync_issues() TO authenticated;