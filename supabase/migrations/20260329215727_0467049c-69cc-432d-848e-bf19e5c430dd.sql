
DROP POLICY "Authenticated users can view customers" ON public.customers;

CREATE POLICY "Authenticated users can view customers"
ON public.customers
FOR SELECT
TO authenticated
USING (
  has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
  OR status = 'lead'
  OR EXISTS (
    SELECT 1 FROM locations l
    WHERE l.customer_id = customers.id AND l.assigned_agent_id = auth.uid()
  )
);
