-- Revoking PUBLIC does not remove an explicit role grant. This project has a
-- default-privilege grant that gives `anon` EXECUTE on new functions in public,
-- so anon kept EXECUTE even after `revoke all ... from public`. Revoke it by
-- name. (Not a leak either way -- the function is SECURITY INVOKER and filters
-- on auth_company_id(), which is null for anon -- but an unauthenticated role
-- has no business holding EXECUTE on a tenant route query.)
revoke all on function public.route_board_week(date, date) from anon;;
