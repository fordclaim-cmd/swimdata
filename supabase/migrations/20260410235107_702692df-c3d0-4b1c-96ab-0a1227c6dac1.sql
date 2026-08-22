
-- 3. Remove customers and visits from Realtime publication
ALTER PUBLICATION supabase_realtime DROP TABLE public.customers;
ALTER PUBLICATION supabase_realtime DROP TABLE public.visits;

-- 4. Jobs: restrict unassigned job visibility to admin/manager
DROP POLICY IF EXISTS "Authenticated users can view jobs" ON public.jobs;
CREATE POLICY "Users can view assigned jobs or admins"
ON public.jobs
FOR SELECT TO authenticated
USING (
  assigned_agent_id = auth.uid()
  OR has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);

-- Fix INSERT policy for jobs
DROP POLICY IF EXISTS "Authenticated users can insert jobs" ON public.jobs;
CREATE POLICY "Users can insert jobs"
ON public.jobs
FOR INSERT TO authenticated
WITH CHECK (
  assigned_agent_id = auth.uid()
  OR has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);
