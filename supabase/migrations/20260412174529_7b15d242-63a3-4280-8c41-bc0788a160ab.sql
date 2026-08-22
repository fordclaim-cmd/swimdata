
-- Customers: Remove the broad "status = lead" condition from SELECT
DROP POLICY IF EXISTS "Authenticated users can view customers" ON public.customers;
CREATE POLICY "Users can view assigned or admin customers"
  ON public.customers FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.customer_id = customers.id AND l.assigned_agent_id = auth.uid()
    )
  );
