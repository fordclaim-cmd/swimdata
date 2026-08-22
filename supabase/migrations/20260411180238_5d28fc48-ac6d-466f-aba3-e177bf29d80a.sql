
-- Drop overly permissive policies
DROP POLICY IF EXISTS "Authenticated users can delete recommended upgrades" ON public.recommended_upgrades;
DROP POLICY IF EXISTS "Authenticated users can insert recommended upgrades" ON public.recommended_upgrades;
DROP POLICY IF EXISTS "Authenticated users can update recommended upgrades" ON public.recommended_upgrades;

-- Replace with proper role-scoped policies
CREATE POLICY "Admins and managers can insert recommended upgrades"
ON public.recommended_upgrades
FOR INSERT
TO authenticated
WITH CHECK (
  has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);

CREATE POLICY "Admins and managers can update recommended upgrades"
ON public.recommended_upgrades
FOR UPDATE
TO authenticated
USING (
  has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);

CREATE POLICY "Admins and managers can delete recommended upgrades"
ON public.recommended_upgrades
FOR DELETE
TO authenticated
USING (
  has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);
