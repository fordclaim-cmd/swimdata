
REVOKE EXECUTE ON FUNCTION public.materialize_route_visits(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.materialize_route_visits(int) TO service_role;
