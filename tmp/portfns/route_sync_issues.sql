CREATE OR REPLACE FUNCTION public.route_sync_issues()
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
    WHERE v.scheduled_date BETWEEN CURRENT_DATE - 7 AND CURRENT_DATE + 21
      AND v.status <> 'cancelled'
      AND v.agent_id IS NOT NULL
      AND v.job_id IS NULL
  ),
  bad AS (
    SELECT w.*
    FROM w
    WHERE NOT EXISTS (
      SELECT 1 FROM public.route_assignments ra
      WHERE ra.location_id = w.location_id
        AND ra.active
        AND ra.agent_id = w.agent_id
    )
  ),
  grouped AS (
    SELECT b.location_id,
           b.agent_id,
           COUNT(*)::int AS visit_count,
           ARRAY_AGG(DISTINCT EXTRACT(DOW FROM b.scheduled_date)::int ORDER BY EXTRACT(DOW FROM b.scheduled_date)::int) AS visit_days,
           MIN(b.scheduled_date) AS next_visit_date
    FROM bad b
    GROUP BY b.location_id, b.agent_id
  )
  SELECT
    g.location_id,
    l.name,
    c.name,
    COALESCE(l.active, false),
    g.agent_id,
    vp.full_name,
    g.visit_count,
    g.visit_days,
    g.next_visit_date,
    ra.id,
    ra.agent_id,
    ap.full_name,
    ra.day_of_week,
    CASE
      WHEN COALESCE(l.active, false) = false THEN 'inactive_pool'
      WHEN ra.id IS NULL THEN 'no_assignment'
      WHEN ra.agent_id IS NULL THEN 'no_tech'
      ELSE 'different_tech'
    END
  FROM grouped g
  JOIN public.locations l ON l.id = g.location_id
  LEFT JOIN public.customers c ON c.id = l.customer_id
  LEFT JOIN public.profiles vp ON vp.user_id = g.agent_id
  LEFT JOIN LATERAL (
    SELECT r.* FROM public.route_assignments r
    WHERE r.location_id = g.location_id AND r.active
    ORDER BY r.updated_at DESC, r.created_at DESC
    LIMIT 1
  ) ra ON true
  LEFT JOIN public.profiles ap ON ap.user_id = ra.agent_id
  WHERE public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')
  ORDER BY vp.full_name NULLS LAST, l.name;
$$;