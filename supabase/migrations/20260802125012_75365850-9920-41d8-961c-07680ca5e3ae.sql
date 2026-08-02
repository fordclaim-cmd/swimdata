CREATE OR REPLACE FUNCTION public.get_own_agent_type(_user_id uuid)
RETURNS agent_type
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.agent_type FROM public.profiles p WHERE p.user_id = _user_id LIMIT 1
$$;

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;

CREATE POLICY "Users can update own profile"
ON public.profiles
FOR UPDATE
USING ((SELECT auth.uid()) = user_id)
WITH CHECK (
  (SELECT auth.uid()) = user_id
  AND (
    agent_type = public.get_own_agent_type((SELECT auth.uid()))
    OR has_role((SELECT auth.uid()), 'admin'::app_role)
  )
);