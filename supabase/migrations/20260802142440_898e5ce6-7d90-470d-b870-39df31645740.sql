
-- Fail-closed permission check. Admins/managers bypass; everyone else needs an
-- explicit granted=true row. Absence of a row means DENIED.
CREATE OR REPLACE FUNCTION public.has_permission(_user_id uuid, _key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    _user_id IS NOT NULL
    AND (
      public.has_role(_user_id, 'admin'::app_role)
      OR public.has_role(_user_id, 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.user_permissions up
        WHERE up.user_id = _user_id
          AND up.permission_key = _key
          AND up.granted = true
      )
    );
$$;

-- Seed current access so the switch to fail-closed changes nothing today.
INSERT INTO public.user_permissions (user_id, permission_key, granted)
SELECT p.user_id, k.key, true
FROM public.profiles p
CROSS JOIN (VALUES
  ('customers.create'), ('quotes.create'), ('jobs.create'),
  ('invoices.create'), ('expenses.create'), ('reports.view')
) AS k(key)
WHERE NOT public.has_role(p.user_id, 'admin'::app_role)
ON CONFLICT (user_id, permission_key) DO NOTHING;

-- Enforce the create permissions in RLS. Policies OR together, so the check
-- must be ANDed into each existing permissive INSERT policy.
DROP POLICY IF EXISTS "Agents can insert customers" ON public.customers;
CREATE POLICY "Agents can insert customers" ON public.customers
FOR INSERT TO authenticated
WITH CHECK (
  (SELECT auth.uid()) IS NOT NULL
  AND public.has_permission((SELECT auth.uid()), 'customers.create')
);

DROP POLICY IF EXISTS "Office can insert invoices" ON public.invoices;
CREATE POLICY "Office can insert invoices" ON public.invoices
FOR INSERT TO authenticated
WITH CHECK (
  has_role((SELECT auth.uid()), 'office'::app_role)
  AND public.has_permission((SELECT auth.uid()), 'invoices.create')
);

DROP POLICY IF EXISTS "Office can insert quotes" ON public.quotes;
CREATE POLICY "Office can insert quotes" ON public.quotes
FOR INSERT TO authenticated
WITH CHECK (
  has_role((SELECT auth.uid()), 'office'::app_role)
  AND public.has_permission((SELECT auth.uid()), 'quotes.create')
);

DROP POLICY IF EXISTS "Office can insert jobs" ON public.jobs;
CREATE POLICY "Office can insert jobs" ON public.jobs
FOR INSERT TO authenticated
WITH CHECK (
  has_role((SELECT auth.uid()), 'office'::app_role)
  AND public.has_permission((SELECT auth.uid()), 'jobs.create')
);

DROP POLICY IF EXISTS "Users can insert jobs" ON public.jobs;
CREATE POLICY "Users can insert jobs" ON public.jobs
FOR INSERT TO authenticated
WITH CHECK (
  (
    assigned_agent_id = (SELECT auth.uid())
    OR has_role((SELECT auth.uid()), 'admin'::app_role)
    OR has_role((SELECT auth.uid()), 'manager'::app_role)
  )
  AND public.has_permission((SELECT auth.uid()), 'jobs.create')
);

DROP POLICY IF EXISTS "Users can insert own expenses" ON public.expenses;
CREATE POLICY "Users can insert own expenses" ON public.expenses
FOR INSERT TO authenticated
WITH CHECK (
  entered_by = (SELECT auth.uid())
  AND public.has_permission((SELECT auth.uid()), 'expenses.create')
);
