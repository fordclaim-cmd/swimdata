-- Recreating the function handed it Supabase's default grant to `anon`, which
-- the execute-grant lockdown had taken away from every route RPC. A dispatcher
-- action is not something a signed-out visitor may call.
revoke all on function public.assign_route_day_tech(integer, uuid, uuid[]) from anon;
revoke all on function public.assign_route_day_tech(integer, uuid, uuid[]) from public;
grant execute on function public.assign_route_day_tech(integer, uuid, uuid[]) to authenticated, service_role;
