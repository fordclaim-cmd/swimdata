REVOKE EXECUTE ON FUNCTION public.unassign_route_day(uuid, integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.assign_route_day_tech(integer, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.swap_route_day_techs(uuid, integer, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unassign_route_day(uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_route_day_tech(integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.swap_route_day_techs(uuid, integer, uuid, integer) TO authenticated;