REVOKE EXECUTE ON FUNCTION public.can_access_location(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.can_access_location(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_access_location(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_location(uuid) TO service_role;