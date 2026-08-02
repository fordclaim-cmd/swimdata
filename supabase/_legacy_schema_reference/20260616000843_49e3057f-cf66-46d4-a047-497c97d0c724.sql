ALTER TABLE public.visits
ADD COLUMN IF NOT EXISTS route_assignment_id UUID REFERENCES public.route_assignments(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS visits_route_assignment_date_unique
ON public.visits (route_assignment_id, scheduled_date)
WHERE route_assignment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_visits_route_assignment_id
ON public.visits (route_assignment_id);