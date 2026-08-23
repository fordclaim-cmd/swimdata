CREATE OR REPLACE FUNCTION public.get_own_agent_type(_user_id uuid)
RETURNS agent_type
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.agent_type FROM public.profiles p WHERE p.user_id = _user_id LIMIT 1
$$;