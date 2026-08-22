ALTER TABLE public.visits
  ADD COLUMN IF NOT EXISTS gps_distance_meters numeric,
  ADD COLUMN IF NOT EXISTS gps_lat double precision,
  ADD COLUMN IF NOT EXISTS gps_lng double precision,
  ADD COLUMN IF NOT EXISTS gps_checked_at timestamptz;