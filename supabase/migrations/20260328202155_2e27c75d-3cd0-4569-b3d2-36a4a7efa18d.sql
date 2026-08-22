
-- Fix 1: Tighten profiles INSERT to explicitly enforce technician for non-admins
DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
CREATE POLICY "Users can insert own profile" ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (
      agent_type = 'technician'::agent_type
      OR has_role(auth.uid(), 'admin'::app_role)
    )
  );

-- Fix 2: Tighten profiles UPDATE to prevent agent_type escalation
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (
      agent_type = (SELECT p.agent_type FROM public.profiles p WHERE p.user_id = auth.uid())
      OR has_role(auth.uid(), 'admin'::app_role)
    )
  );

-- Fix 3: Tighten locations SELECT to restrict sensitive fields to admins/assigned agents only
-- We use a view approach instead: restrict the main SELECT policy so only admins and assigned agents see all data
-- Managers can still see locations but we scope it through has_role check on the manager role table
DROP POLICY IF EXISTS "Authenticated users can view locations" ON public.locations;
CREATE POLICY "Authenticated users can view locations" ON public.locations
  FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR assigned_agent_id = auth.uid()
    OR has_role(auth.uid(), 'manager'::app_role)
  );
