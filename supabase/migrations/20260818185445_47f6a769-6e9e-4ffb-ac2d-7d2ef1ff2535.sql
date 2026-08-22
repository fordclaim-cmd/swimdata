CREATE INDEX IF NOT EXISTS idx_requests_status ON public.requests (status);
CREATE INDEX IF NOT EXISTS idx_visits_date_status ON public.visits (scheduled_date, status);
CREATE INDEX IF NOT EXISTS idx_locations_active_monthly ON public.locations (active, monthly_service_client);
ANALYZE public.requests;
ANALYZE public.visits;
ANALYZE public.locations;