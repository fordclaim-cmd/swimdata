
-- Allow office role to access locations in helper function
CREATE OR REPLACE FUNCTION public.can_access_location(_loc_id uuid)
 RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.has_role(auth.uid(), 'manager'::app_role)
    OR public.has_role(auth.uid(), 'office'::app_role)
    OR EXISTS (SELECT 1 FROM public.locations l WHERE l.id = _loc_id AND l.assigned_agent_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.visits v WHERE v.location_id = _loc_id AND v.agent_id = auth.uid());
$$;

-- CUSTOMERS: view
CREATE POLICY "Office can view customers" ON public.customers
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update customers" ON public.customers
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- LOCATIONS: view + update (insert already open)
CREATE POLICY "Office can view locations" ON public.locations
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update locations" ON public.locations
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- JOBS
CREATE POLICY "Office can view jobs" ON public.jobs
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can insert jobs" ON public.jobs
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update jobs" ON public.jobs
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- QUOTES
CREATE POLICY "Office can view quotes" ON public.quotes
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can insert quotes" ON public.quotes
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update quotes" ON public.quotes
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- INVOICES
CREATE POLICY "Office can view invoices" ON public.invoices
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can insert invoices" ON public.invoices
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update invoices" ON public.invoices
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- REQUESTS (Work Orders)
CREATE POLICY "Office can view requests" ON public.requests
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can insert requests" ON public.requests
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update requests" ON public.requests
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- EXPENSES (insert already open to own; view/update mirror manager)
CREATE POLICY "Office can view expenses" ON public.expenses
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can update expenses" ON public.expenses
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));

-- LINE ITEMS / TEAM (mirror manager-ish)
CREATE POLICY "Office can manage invoice line items" ON public.invoice_line_items
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can manage quote line items" ON public.quote_line_items
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can manage invoice locations" ON public.invoice_locations
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
CREATE POLICY "Office can manage job team" ON public.job_team_members
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'office'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'office'::app_role));
