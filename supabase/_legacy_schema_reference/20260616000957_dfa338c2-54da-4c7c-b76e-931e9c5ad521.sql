ALTER TABLE public.visits
DROP CONSTRAINT IF EXISTS visits_route_assignment_date_key;

ALTER TABLE public.visits
ADD CONSTRAINT visits_route_assignment_date_key UNIQUE (route_assignment_id, scheduled_date);