CREATE TABLE IF NOT EXISTS public.route_assignments (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  location_id UUID NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  visit_frequency public.visit_type NOT NULL DEFAULT 'weekly_maintenance',
  route_order INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.route_assignments TO authenticated;
GRANT ALL ON public.route_assignments TO service_role;

ALTER TABLE public.route_assignments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can manage route assignments"
ON public.route_assignments
FOR ALL
TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'manager'::app_role))
WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Agents can view own route assignments"
ON public.route_assignments
FOR SELECT
TO authenticated
USING (agent_id = auth.uid());

CREATE TRIGGER update_route_assignments_updated_at
BEFORE UPDATE ON public.route_assignments
FOR EACH ROW
EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX IF NOT EXISTS idx_route_assignments_day_agent
ON public.route_assignments (day_of_week, agent_id)
WHERE active = true;

CREATE INDEX IF NOT EXISTS idx_route_assignments_location
ON public.route_assignments (location_id)
WHERE active = true;

INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active)
SELECT l.id, l.assigned_agent_id, l.day_of_week, l.visit_frequency, 0, true
FROM public.locations l
WHERE l.active = true
  AND l.assigned_agent_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.route_assignments ra
    WHERE ra.location_id = l.id
      AND ra.agent_id = l.assigned_agent_id
      AND ra.day_of_week = l.day_of_week
      AND ra.active = true
  );

DROP INDEX IF EXISTS public.visits_agent_location_date_unique;
CREATE INDEX IF NOT EXISTS idx_visits_agent_location_date
ON public.visits (agent_id, location_id, scheduled_date);