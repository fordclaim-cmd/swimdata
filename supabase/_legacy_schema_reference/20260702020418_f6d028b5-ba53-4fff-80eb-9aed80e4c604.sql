DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    CREATE EXTENSION pg_cron;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'materialize-route-visits-nightly') THEN
    PERFORM cron.unschedule('materialize-route-visits-nightly');
  END IF;
END $$;

-- 05:00 America/New_York → 09:00 UTC (during EST). Chosen to match the existing
-- overnight cron pattern in this project; DST months fire an hour earlier local.
SELECT cron.schedule(
  'materialize-route-visits-nightly',
  '0 9 * * *',
  $$SELECT public.materialize_route_visits(14);$$
);

-- Run once immediately so the next 14 days fill in now.
SELECT public.materialize_route_visits(14);