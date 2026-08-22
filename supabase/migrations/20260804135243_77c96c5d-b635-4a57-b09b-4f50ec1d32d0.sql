CREATE OR REPLACE VIEW public.v_route_map_stops AS
WITH visits AS (
  SELECT
    v.id,
    'visit'::text AS kind,
    v.scheduled_date,
    v.scheduled_time,
    v.status::text AS status,
    v.route_order,
    v.agent_id,
    NULL::text AS description,
    v.location_id
  FROM public.visits v
  WHERE v.status <> 'cancelled'
),
jobs AS (
  SELECT
    j.id,
    'job'::text AS kind,
    j.scheduled_date,
    j.scheduled_time,
    j.status::text AS status,
    9999 AS route_order,
    j.assigned_agent_id AS agent_id,
    NULL::text AS description,
    j.location_id
  FROM public.jobs j
  WHERE j.status IN ('pending','scheduled','in_progress','completed')
),
requests AS (
  SELECT
    r.id,
    'request'::text AS kind,
    r.scheduled_date,
    r.scheduled_time,
    CASE
      WHEN r.status IN ('assessment_complete','converted') THEN 'completed'::text
      ELSE r.status::text
    END AS status,
    9998 AS route_order,
    r.assigned_to AS agent_id,
    r.description,
    r.location_id
  FROM public.requests r
  WHERE r.status <> 'archived'
)
SELECT * FROM visits
UNION ALL
SELECT * FROM jobs
UNION ALL
SELECT * FROM requests;

GRANT SELECT ON public.v_route_map_stops TO authenticated;
GRANT ALL ON public.v_route_map_stops TO service_role;