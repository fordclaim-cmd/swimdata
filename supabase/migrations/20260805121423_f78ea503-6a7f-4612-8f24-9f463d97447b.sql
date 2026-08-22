CREATE OR REPLACE VIEW public.v_route_map_stops AS
 WITH stops AS (
         SELECT v.id, 'visit'::text AS kind, v.scheduled_date, v.scheduled_time,
            v.status::text AS status, COALESCE(v.route_order, 9999) AS route_order,
            v.agent_id, NULL::text AS description, v.location_id,
            NULL::uuid AS customer_id, NULL::jsonb AS location_override
           FROM visits v WHERE v.status <> 'cancelled'::visit_status
        UNION ALL
         SELECT j.id, 'job'::text, j.scheduled_date, j.scheduled_time, j.status::text,
            COALESCE(j.route_order, 9999), j.assigned_agent_id, NULL::text, j.location_id,
            j.customer_id, NULL::jsonb
           FROM jobs j
          WHERE j.status = ANY (ARRAY['pending'::job_status, 'scheduled'::job_status, 'in_progress'::job_status, 'completed'::job_status])
        UNION ALL
         SELECT r.id, 'request'::text, r.scheduled_date, r.scheduled_time,
                CASE WHEN r.status = ANY (ARRAY['assessment_complete'::request_status, 'converted'::request_status]) THEN 'completed'::text
                     ELSE r.status::text END,
            COALESCE(r.route_order, 9998), r.assigned_to, r.description, r.location_id,
            r.customer_id, r.location_override
           FROM requests r WHERE r.status <> 'archived'::request_status
        )
 SELECT s.id, s.kind, s.scheduled_date, s.scheduled_time, s.status, s.route_order,
    s.agent_id, s.description, s.location_id,
    COALESCE(NULLIF(s.location_override ->> 'name', ''), l.name, cust.name) AS location_name,
    COALESCE(NULLIF(s.location_override ->> 'address', ''), NULLIF(l.address, ''), NULLIF(cust.address, '')) AS location_address,
    COALESCE(NULLIF(s.location_override ->> 'city', ''), NULLIF(l.city, ''), NULLIF(cust.city, '')) AS location_city,
    COALESCE(NULLIF(s.location_override ->> 'state', ''), NULLIF(l.state, ''), NULLIF(cust.state, '')) AS location_state,
    COALESCE(NULLIF(s.location_override ->> 'zip', ''), NULLIF(l.zip, ''), NULLIF(cust.zip, '')) AS location_zip,
    CASE WHEN NULLIF(s.location_override ->> 'address', '') IS NOT NULL
              AND NULLIF(s.location_override ->> 'lat', '') IS NOT NULL
         THEN (s.location_override ->> 'lat')::double precision
         ELSE COALESCE(l.lat, NULLIF(s.location_override ->> 'lat', '')::double precision) END AS location_lat,
    CASE WHEN NULLIF(s.location_override ->> 'address', '') IS NOT NULL
              AND NULLIF(s.location_override ->> 'lng', '') IS NOT NULL
         THEN (s.location_override ->> 'lng')::double precision
         ELSE COALESCE(l.lng, NULLIF(s.location_override ->> 'lng', '')::double precision) END AS location_lng,
    COALESCE(lc.name, cust.name) AS customer_name
   FROM stops s
     LEFT JOIN locations l ON l.id = s.location_id
     LEFT JOIN customers lc ON lc.id = l.customer_id
     LEFT JOIN customers cust ON cust.id = s.customer_id
  WHERE COALESCE(lc.status, cust.status, 'active'::customer_status) <> 'archived'::customer_status;

ALTER VIEW public.v_route_map_stops SET (security_invoker = on);
GRANT SELECT ON public.v_route_map_stops TO authenticated;