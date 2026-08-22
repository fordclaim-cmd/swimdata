-- Daily snapshot of active stop counts per tech/day
CREATE TABLE public.route_stop_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_date date NOT NULL DEFAULT CURRENT_DATE,
  agent_id uuid NOT NULL,
  day_of_week integer NOT NULL,
  stop_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_date, agent_id, day_of_week)
);

GRANT SELECT ON public.route_stop_snapshots TO authenticated;
GRANT ALL ON public.route_stop_snapshots TO service_role;
ALTER TABLE public.route_stop_snapshots ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view route snapshots"
ON public.route_stop_snapshots FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

-- Alerts raised when a route shrinks unexpectedly
CREATE TABLE public.route_drop_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL,
  day_of_week integer NOT NULL,
  previous_count integer NOT NULL,
  current_count integer NOT NULL,
  stops_lost integer NOT NULL,
  drop_pct numeric NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical','warning')),
  baseline_date date NOT NULL,
  acknowledged boolean NOT NULL DEFAULT false,
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE INDEX idx_route_drop_alerts_open ON public.route_drop_alerts (acknowledged, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON public.route_drop_alerts TO authenticated;
GRANT ALL ON public.route_drop_alerts TO service_role;
ALTER TABLE public.route_drop_alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view route drop alerts"
ON public.route_drop_alerts FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE POLICY "Admins and managers can acknowledge route drop alerts"
ON public.route_drop_alerts FOR UPDATE TO authenticated
USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'))
WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE TRIGGER trg_route_drop_alerts_updated_at
BEFORE UPDATE ON public.route_drop_alerts
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER trg_route_drop_alerts_stamp_actor
BEFORE INSERT OR UPDATE ON public.route_drop_alerts
FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

-- Detect drops vs the latest prior snapshot, then record today's snapshot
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

REVOKE ALL ON FUNCTION public.check_route_stop_drops() FROM public;
GRANT EXECUTE ON FUNCTION public.check_route_stop_drops() TO authenticated, service_role;