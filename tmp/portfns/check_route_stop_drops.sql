CREATE OR REPLACE FUNCTION public.check_route_stop_drops()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _alerts integer := 0;
BEGIN
  WITH current_counts AS (
    SELECT ra.agent_id, ra.day_of_week, count(*)::int AS stop_count
    FROM public.route_assignments ra
    WHERE ra.agent_id IS NOT NULL
      AND COALESCE(ra.active, true) = true
      AND (ra.end_date IS NULL OR ra.end_date >= CURRENT_DATE)
    GROUP BY ra.agent_id, ra.day_of_week
  ),
  baseline AS (
    SELECT DISTINCT ON (s.agent_id, s.day_of_week)
      s.agent_id, s.day_of_week, s.stop_count, s.snapshot_date
    FROM public.route_stop_snapshots s
    WHERE s.snapshot_date < CURRENT_DATE
    ORDER BY s.agent_id, s.day_of_week, s.snapshot_date DESC
  ),
  compared AS (
    SELECT
      b.agent_id,
      b.day_of_week,
      b.stop_count AS previous_count,
      COALESCE(c.stop_count, 0) AS current_count,
      b.snapshot_date AS baseline_date,
      b.stop_count - COALESCE(c.stop_count, 0) AS stops_lost
    FROM baseline b
    LEFT JOIN current_counts c
      ON c.agent_id = b.agent_id AND c.day_of_week = b.day_of_week
    WHERE b.stop_count > 0
  ),
  flagged AS (
    SELECT *,
      round((stops_lost::numeric / previous_count) * 100, 1) AS drop_pct,
      CASE WHEN current_count = 0 THEN 'critical' ELSE 'warning' END AS severity
    FROM compared
    WHERE current_count = 0
       OR (stops_lost >= 3 AND (stops_lost::numeric / previous_count) >= 0.25)
  ),
  inserted AS (
    INSERT INTO public.route_drop_alerts
      (agent_id, day_of_week, previous_count, current_count, stops_lost, drop_pct, severity, baseline_date)
    SELECT f.agent_id, f.day_of_week, f.previous_count, f.current_count, f.stops_lost, f.drop_pct, f.severity, f.baseline_date
    FROM flagged f
    WHERE NOT EXISTS (
      SELECT 1 FROM public.route_drop_alerts a
      WHERE a.agent_id = f.agent_id
        AND a.day_of_week = f.day_of_week
        AND a.acknowledged = false
        AND a.current_count = f.current_count
    )
    RETURNING 1
  )
  SELECT count(*)::int INTO _alerts FROM inserted;

  INSERT INTO public.route_stop_snapshots (snapshot_date, agent_id, day_of_week, stop_count)
  SELECT CURRENT_DATE, ra.agent_id, ra.day_of_week, count(*)::int
  FROM public.route_assignments ra
  WHERE ra.agent_id IS NOT NULL
    AND COALESCE(ra.active, true) = true
    AND (ra.end_date IS NULL OR ra.end_date >= CURRENT_DATE)
  GROUP BY ra.agent_id, ra.day_of_week
  ON CONFLICT (snapshot_date, agent_id, day_of_week)
  DO UPDATE SET stop_count = EXCLUDED.stop_count;

  RETURN _alerts;
END;
$$;