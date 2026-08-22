CREATE OR REPLACE FUNCTION public.promote_completed_stop(_agent uuid, _date date, _kind text, _id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _agent IS NULL OR _date IS NULL THEN RETURN; END IF;

  WITH stops AS (
    SELECT v.id, 'visit'::text AS kind, COALESCE(v.route_order, 9999) AS ro,
           (v.status::text = 'completed') AS done
    FROM public.visits v
    WHERE v.agent_id = _agent AND v.scheduled_date = _date
      AND v.status <> 'cancelled'::visit_status
    UNION ALL
    SELECT j.id, 'job', COALESCE(j.route_order, 9999),
           (j.status::text = 'completed')
    FROM public.jobs j
    WHERE j.assigned_agent_id = _agent AND j.scheduled_date = _date
      AND j.status = ANY (ARRAY['pending','scheduled','in_progress','completed']::job_status[])
    UNION ALL
    SELECT r.id, 'request', COALESCE(r.route_order, 9998),
           (r.status = ANY (ARRAY['assessment_complete','converted']::request_status[]))
    FROM public.requests r
    WHERE r.assigned_to = _agent AND r.scheduled_date = _date
      AND r.status <> 'archived'::request_status
  ), ranked AS (
    SELECT id, kind,
           (row_number() OVER (
              ORDER BY CASE WHEN done THEN 0 ELSE 1 END,
                       CASE WHEN id = _id AND kind = _kind THEN 1 ELSE 0 END,
                       ro, id
            ) - 1)::int AS new_order
    FROM stops
  )
  , u1 AS (
    UPDATE public.visits v SET route_order = k.new_order
    FROM ranked k WHERE k.kind = 'visit' AND k.id = v.id
      AND v.route_order IS DISTINCT FROM k.new_order
    RETURNING 1
  )
  , u2 AS (
    UPDATE public.jobs j SET route_order = k.new_order
    FROM ranked k WHERE k.kind = 'job' AND k.id = j.id
      AND j.route_order IS DISTINCT FROM k.new_order
    RETURNING 1
  )
  UPDATE public.requests r SET route_order = k.new_order
  FROM ranked k WHERE k.kind = 'request' AND k.id = r.id
    AND r.route_order IS DISTINCT FROM k.new_order;
END;
$$;

GRANT EXECUTE ON FUNCTION public.promote_completed_stop(uuid, date, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tg_promote_visit_completed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.promote_completed_stop(NEW.agent_id, NEW.scheduled_date, 'visit', NEW.id);
  RETURN NULL;
END; $$;

CREATE OR REPLACE FUNCTION public.tg_promote_job_completed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.promote_completed_stop(NEW.assigned_agent_id, NEW.scheduled_date, 'job', NEW.id);
  RETURN NULL;
END; $$;

CREATE OR REPLACE FUNCTION public.tg_promote_request_completed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.promote_completed_stop(NEW.assigned_to, NEW.scheduled_date, 'request', NEW.id);
  RETURN NULL;
END; $$;

DROP TRIGGER IF EXISTS promote_visit_completed ON public.visits;
CREATE TRIGGER promote_visit_completed
AFTER UPDATE OF status ON public.visits
FOR EACH ROW
WHEN (NEW.status::text = 'completed' AND OLD.status::text IS DISTINCT FROM 'completed')
EXECUTE FUNCTION public.tg_promote_visit_completed();

DROP TRIGGER IF EXISTS promote_job_completed ON public.jobs;
CREATE TRIGGER promote_job_completed
AFTER UPDATE OF status ON public.jobs
FOR EACH ROW
WHEN (NEW.status::text = 'completed' AND OLD.status::text IS DISTINCT FROM 'completed')
EXECUTE FUNCTION public.tg_promote_job_completed();

DROP TRIGGER IF EXISTS promote_request_completed ON public.requests;
CREATE TRIGGER promote_request_completed
AFTER UPDATE OF status ON public.requests
FOR EACH ROW
WHEN (NEW.status::text IN ('assessment_complete','converted')
      AND OLD.status::text NOT IN ('assessment_complete','converted'))
EXECUTE FUNCTION public.tg_promote_request_completed();

DROP VIEW IF EXISTS public.v_route_map_stops;
CREATE VIEW public.v_route_map_stops AS
WITH stops AS (
  SELECT v.id, 'visit'::text AS kind, v.scheduled_date, v.scheduled_time,
         v.status::text AS status, COALESCE(v.route_order, 9999) AS route_order, v.agent_id,
         NULL::text AS description, v.location_id
  FROM public.visits v
  WHERE v.status <> 'cancelled'::visit_status
  UNION ALL
  SELECT j.id, 'job'::text, j.scheduled_date, j.scheduled_time,
         j.status::text, COALESCE(j.route_order, 9999), j.assigned_agent_id, NULL::text, j.location_id
  FROM public.jobs j
  WHERE j.status = ANY (ARRAY['pending'::job_status,'scheduled'::job_status,'in_progress'::job_status,'completed'::job_status])
  UNION ALL
  SELECT r.id, 'request'::text, r.scheduled_date, r.scheduled_time,
         CASE WHEN r.status = ANY (ARRAY['assessment_complete'::request_status,'converted'::request_status])
              THEN 'completed'::text ELSE r.status::text END,
         COALESCE(r.route_order, 9998), r.assigned_to, r.description, r.location_id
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