CREATE OR REPLACE FUNCTION public.get_assignable_staff()
RETURNS TABLE(user_id uuid, full_name text, agent_type public.agent_type)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.user_id, p.full_name, p.agent_type
  FROM public.profiles p
  WHERE p.agent_type IN ('technician','manager')
     OR EXISTS (
       SELECT 1 FROM public.user_roles ur
       WHERE ur.user_id = p.user_id AND ur.role IN ('admin','manager')
     )
     OR EXISTS (
       SELECT 1 FROM public.route_assignments ra
       WHERE ra.agent_id = p.user_id AND ra.active
     )
  ORDER BY p.full_name
$$;

REVOKE ALL ON FUNCTION public.get_assignable_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_assignable_staff() TO authenticated;