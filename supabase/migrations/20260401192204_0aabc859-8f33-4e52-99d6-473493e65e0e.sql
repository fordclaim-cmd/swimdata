
-- Drop existing overly permissive policies on requests
DROP POLICY IF EXISTS "Authenticated users can view requests" ON public.requests;
DROP POLICY IF EXISTS "Authenticated users can insert requests" ON public.requests;
DROP POLICY IF EXISTS "Authenticated users can update requests" ON public.requests;

-- Admins have full access
CREATE POLICY "Admins can manage all requests" ON public.requests
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- Managers can view and update all requests
CREATE POLICY "Managers can view requests" ON public.requests
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Managers can update requests" ON public.requests
  FOR UPDATE TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Managers can insert requests" ON public.requests
  FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(), 'manager'::app_role));

-- Agents can only see/update requests assigned to them or created by them
CREATE POLICY "Agents can view assigned requests" ON public.requests
  FOR SELECT TO authenticated
  USING (created_by = auth.uid() OR assigned_to = auth.uid());

CREATE POLICY "Agents can insert own requests" ON public.requests
  FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid());

CREATE POLICY "Agents can update assigned requests" ON public.requests
  FOR UPDATE TO authenticated
  USING (created_by = auth.uid() OR assigned_to = auth.uid())
  WITH CHECK (created_by = auth.uid() OR assigned_to = auth.uid());
