
-- Broaden locations SELECT policy so techs can read the location row
-- for any work they're assigned to (visits, jobs, requests, tasks, active route assignments).
DROP POLICY IF EXISTS "Authenticated users can view locations" ON public.locations;

CREATE POLICY "Authenticated users can view locations"
ON public.locations
FOR SELECT
TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::app_role)
  OR public.has_role(auth.uid(), 'manager'::app_role)
  OR assigned_agent_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.visits v WHERE v.location_id = locations.id AND v.agent_id = auth.uid())
  OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.location_id = locations.id AND j.assigned_agent_id = auth.uid())
  OR EXISTS (SELECT 1 FROM public.requests r WHERE r.location_id = locations.id AND r.assigned_to = auth.uid())
  OR EXISTS (SELECT 1 FROM public.tasks t WHERE t.location_id = locations.id AND t.assigned_to = auth.uid())
  OR EXISTS (SELECT 1 FROM public.route_assignments ra WHERE ra.location_id = locations.id AND ra.agent_id = auth.uid() AND COALESCE(ra.active, true) = true)
);
