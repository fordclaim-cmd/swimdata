CREATE INDEX IF NOT EXISTS idx_locations_active_address ON public.locations (active, address);
CREATE INDEX IF NOT EXISTS idx_locations_active_day ON public.locations (active, day_of_week);
ANALYZE public.locations;