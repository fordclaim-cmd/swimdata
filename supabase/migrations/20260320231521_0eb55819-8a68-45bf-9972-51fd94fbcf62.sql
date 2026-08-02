
-- =============================================
-- FIX 1: Prevent privilege escalation on user_roles
-- Drop the implicit ALL policy and replace with explicit admin-only policies
-- =============================================

-- user_roles: add explicit INSERT restriction (only admins)
DROP POLICY IF EXISTS "Admins can manage roles" ON public.user_roles;
CREATE POLICY "Admins can manage roles"
  ON public.user_roles FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- =============================================
-- FIX 2: Jobs policies - change from public to authenticated
-- =============================================

DROP POLICY IF EXISTS "Admins can manage all jobs" ON public.jobs;
CREATE POLICY "Admins can manage all jobs"
  ON public.jobs FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Agents can insert jobs" ON public.jobs;
CREATE POLICY "Agents can insert jobs"
  ON public.jobs FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Agents can update assigned jobs" ON public.jobs;
CREATE POLICY "Agents can update assigned jobs"
  ON public.jobs FOR UPDATE TO authenticated
  USING (assigned_agent_id = auth.uid());

DROP POLICY IF EXISTS "Agents can view assigned jobs" ON public.jobs;
CREATE POLICY "Agents can view assigned jobs"
  ON public.jobs FOR SELECT TO authenticated
  USING (assigned_agent_id = auth.uid() OR has_role(auth.uid(), 'admin'::app_role));

-- =============================================
-- FIX 3: Visits - change delete policy from public to authenticated
-- =============================================

DROP POLICY IF EXISTS "Agents can delete own visits" ON public.visits;
CREATE POLICY "Agents can delete own visits"
  ON public.visits FOR DELETE TO authenticated
  USING (agent_id = auth.uid());

-- =============================================
-- FIX 4: Locations insert - change from public to authenticated
-- =============================================

DROP POLICY IF EXISTS "Agents can insert locations" ON public.locations;
CREATE POLICY "Agents can insert locations"
  ON public.locations FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

-- =============================================
-- FIX 5: Customers insert - change from public to authenticated
-- =============================================

DROP POLICY IF EXISTS "Agents can insert customers" ON public.customers;
CREATE POLICY "Agents can insert customers"
  ON public.customers FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

-- =============================================
-- FIX 6: Restrict customer PII - only admins and assigned agents
-- =============================================

DROP POLICY IF EXISTS "Authenticated users can view customers" ON public.customers;
CREATE POLICY "Authenticated users can view customers"
  ON public.customers FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.customer_id = customers.id
        AND l.assigned_agent_id = auth.uid()
    )
  );

-- =============================================
-- FIX 7: Restrict location data - only admins, managers, and assigned agents
-- =============================================

DROP POLICY IF EXISTS "Authenticated users can view locations" ON public.locations;
CREATE POLICY "Authenticated users can view locations"
  ON public.locations FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR assigned_agent_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND p.agent_type = 'manager'
    )
  );

-- =============================================
-- FIX 8: Restrict integrations - admins should NOT see other users' tokens
-- =============================================

DROP POLICY IF EXISTS "Admins can manage all integrations" ON public.integrations;
CREATE POLICY "Admins can manage all integrations"
  ON public.integrations FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
