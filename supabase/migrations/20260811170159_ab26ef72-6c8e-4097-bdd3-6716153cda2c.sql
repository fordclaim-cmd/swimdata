DROP POLICY IF EXISTS "Admins and managers can update customer reports" ON public.customer_reports;
DROP POLICY IF EXISTS "Admins and managers can delete customer reports" ON public.customer_reports;

CREATE POLICY "Admins or owners can update customer reports"
ON public.customer_reports FOR UPDATE TO authenticated
USING (public.has_role(auth.uid(), 'admin') OR created_by = auth.uid())
WITH CHECK (public.has_role(auth.uid(), 'admin') OR created_by = auth.uid());

CREATE POLICY "Admins or owners can delete customer reports"
ON public.customer_reports FOR DELETE TO authenticated
USING (public.has_role(auth.uid(), 'admin') OR created_by = auth.uid());

DROP POLICY IF EXISTS "Users can edit their own comments" ON public.customer_comments;
DROP POLICY IF EXISTS "Users delete own comments or staff delete any" ON public.customer_comments;

CREATE POLICY "Admins or owners can update customer comments"
ON public.customer_comments FOR UPDATE TO authenticated
USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))
WITH CHECK (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins or owners can delete customer comments"
ON public.customer_comments FOR DELETE TO authenticated
USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));