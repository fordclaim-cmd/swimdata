ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS route_order integer;
ALTER TABLE public.requests ADD COLUMN IF NOT EXISTS route_order integer;

CREATE INDEX IF NOT EXISTS jobs_daily_route_order_idx
  ON public.jobs (assigned_agent_id, scheduled_date, route_order)
  WHERE assigned_agent_id IS NOT NULL AND scheduled_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS requests_daily_route_order_idx
  ON public.requests (assigned_to, scheduled_date, route_order)
  WHERE assigned_to IS NOT NULL AND scheduled_date IS NOT NULL;