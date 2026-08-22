DROP VIEW IF EXISTS public.v_route_map_stops;

CREATE VIEW public.v_route_map_stops AS
WITH stops AS (
  SELECT v.id, 'visit'::text AS kind, v.scheduled_date, v.scheduled_time,
         v.status::text AS status, v.route_order, v.agent_id,
         NULL::text AS description, v.location_id
  FROM public.visits v
  WHERE v.status <> 'cancelled'::visit_status
  UNION ALL
  SELECT j.id, 'job'::text, j.scheduled_date, j.scheduled_time,
         j.status::text, 9999, j.assigned_agent_id, NULL::text, j.location_id
  FROM public.jobs j
  WHERE j.status = ANY (ARRAY['pending'::job_status,'scheduled'::job_status,'in_progress'::job_status,'completed'::job_status])
  UNION ALL
  SELECT r.id, 'request'::text, r.scheduled_date, r.scheduled_time,
         CASE WHEN r.status = ANY (ARRAY['assessment_complete'::request_status,'converted'::request_status])
              THEN 'completed'::text ELSE r.status::text END,
         9998, r.assigned_to, r.description, r.location_id
  FROM public.requests r
  WHERE r.status <> 'archived'::request_status
)
SELECT s.id, s.kind, s.scheduled_date, s.scheduled_time, s.status, s.route_order,
       s.agent_id, s.description, s.location_id,
       l.name  AS location_name,
       l.address AS location_address,
       l.city  AS location_city,
       l.state AS location_state,
       l.zip   AS location_zip,
       l.lat   AS location_lat,
       l.lng   AS location_lng,
       c.name  AS customer_name
FROM stops s
LEFT JOIN public.locations l ON l.id = s.location_id
LEFT JOIN public.customers c ON c.id = l.customer_id;

ALTER VIEW public.v_route_map_stops SET (security_invoker = on);

GRANT SELECT ON public.v_route_map_stops TO authenticated;
GRANT ALL ON public.v_route_map_stops TO service_role;