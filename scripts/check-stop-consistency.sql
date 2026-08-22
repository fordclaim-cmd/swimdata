-- Read-only consistency check: does the map's v_route_map_stops view produce the
-- SAME stop set, SAME order and SAME stop numbers as the Route Dashboard's
-- per-table queries? The dashboard is the source of truth.
--
-- Usage:  psql -v day="'2026-08-04'" -f scripts/check-stop-consistency.sql
--         (defaults to CURRENT_DATE when :day is not supplied)
--
-- Any row returned = drift that must be fixed. No rows = the views agree.
\set ON_ERROR_STOP on
\if :{?day}
\else
  \set day 'CURRENT_DATE'
\endif

WITH params AS (SELECT (:day)::date AS d),
-- ---- What the Route Dashboard builds client-side, expressed in SQL ----
dashboard AS (
  SELECT v.id::text AS raw_id, 'visit' AS kind, v.agent_id,
         COALESCE(v.route_order, 9999) AS route_order,
         CASE WHEN v.status::text = 'pending' THEN 'scheduled' ELSE v.status::text END AS status
  FROM visits v, params p
  WHERE v.scheduled_date = p.d AND v.status <> 'cancelled'::visit_status
  UNION ALL
  SELECT j.id::text, 'job', j.assigned_agent_id, COALESCE(j.route_order, 9999),
         CASE WHEN j.status::text = 'pending' THEN 'scheduled' ELSE j.status::text END
  FROM jobs j, params p
  WHERE j.scheduled_date = p.d
    AND j.status = ANY (ARRAY['pending','scheduled','in_progress','completed']::job_status[])
  UNION ALL
  SELECT r.id::text, 'request', r.assigned_to, COALESCE(r.route_order, 9998),
         CASE WHEN r.status::text IN ('assessment_complete','converted') THEN 'completed'
              WHEN r.status::text = 'new' THEN 'scheduled'
              ELSE r.status::text END
  FROM requests r, params p
  WHERE r.scheduled_date = p.d AND r.status <> 'archived'::request_status
),
-- ---- What the mobile Map reads ----
mapview AS (
  SELECT s.id::text AS raw_id, s.kind, s.agent_id, s.route_order,
         CASE WHEN s.status = 'pending' THEN 'scheduled'
              WHEN s.status = 'new' THEN 'scheduled'
              ELSE s.status END AS status
  FROM v_route_map_stops s, params p
  WHERE s.scheduled_date = p.d
),
-- Stop numbers are per technician, ordered exactly as both screens sort.
d_num AS (
  SELECT *, row_number() OVER (PARTITION BY agent_id ORDER BY route_order, raw_id) AS n
  FROM dashboard
),
m_num AS (
  SELECT *, row_number() OVER (PARTITION BY agent_id ORDER BY route_order, raw_id) AS n
  FROM mapview
)
SELECT
  COALESCE(d.agent_id, m.agent_id)              AS agent_id,
  COALESCE(d.raw_id, m.raw_id)                  AS stop_id,
  COALESCE(d.kind, m.kind)                      AS kind,
  CASE
    WHEN m.raw_id IS NULL THEN 'MISSING FROM MAP'
    WHEN d.raw_id IS NULL THEN 'EXTRA IN MAP'
    WHEN d.n IS DISTINCT FROM m.n THEN 'STOP NUMBER MISMATCH'
    WHEN d.status IS DISTINCT FROM m.status THEN 'STATUS MISMATCH'
    ELSE 'ROUTE ORDER MISMATCH'
  END                                           AS problem,
  d.n AS dashboard_number, m.n AS map_number,
  d.route_order AS dashboard_route_order, m.route_order AS map_route_order,
  d.status AS dashboard_status, m.status AS map_status
FROM d_num d
FULL OUTER JOIN m_num m ON m.raw_id = d.raw_id AND m.kind = d.kind
WHERE d.raw_id IS NULL
   OR m.raw_id IS NULL
   OR d.n IS DISTINCT FROM m.n
   OR d.route_order IS DISTINCT FROM m.route_order
   OR d.status IS DISTINCT FROM m.status
ORDER BY 1, 5, 2;
