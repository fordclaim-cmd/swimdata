-- Weekly Route Board: aggregate stop counts server-side.
--
-- The board previously selected every visit row for the week and counted them
-- in the browser. Two problems, both silent:
--
--   1. PostgREST caps result sets at max-rows (1000 by default, and this
--      project sets no override). A company with ~200 stops/day crosses that
--      inside one week, and the truncation is NOT an error -- the board would
--      just render fewer stops than exist, with nothing to indicate why. The
--      current tenant peaks at 261/wk so it has never tripped, but this is a
--      multi-tenant product and a larger customer trips it on day one.
--
--   2. It shipped ~1000 rows over the wire to compute a handful of integers.
--
-- The board renders only "N stops" and "N completed" per tech per day, so the
-- counts are all it ever needed.
--
-- SECURITY INVOKER (the default, stated here for the reader) so the caller's
-- RLS still applies. The explicit auth_company_id() predicate is belt-and-
-- braces and lets the planner use the tenant index.
--
-- Counts are cast to int: count(*) is bigint, and PostgREST serialises bigint
-- as a JSON *string*, which would make a `total: number` TS type a runtime lie.
drop function if exists public.route_board_week(date, date);
create function public.route_board_week(_start date, _end date)
returns table (
  agent_id       uuid,
  scheduled_date date,
  total          int,
  completed      int
)
language sql
stable
security invoker
set search_path = public
as $$
  select v.agent_id,
         v.scheduled_date,
         count(*)::int                                        as total,
         (count(*) filter (where v.status = 'completed'))::int as completed
  from public.visits v
  where v.company_id = public.auth_company_id()
    and v.scheduled_date between _start and _end
    and v.status <> 'cancelled'
  group by v.agent_id, v.scheduled_date;
$$;

-- Postgres grants EXECUTE to PUBLIC by default, so REVOKE FROM anon alone is a
-- no-op. Revoke from PUBLIC first, then grant only what should reach it.
revoke all on function public.route_board_week(date, date) from public;
grant execute on function public.route_board_week(date, date) to authenticated;

-- Revoking PUBLIC does not remove an explicit role grant. This project has a
-- default-privilege grant handing `anon` EXECUTE on new functions in public, so
-- anon kept EXECUTE even after the revoke above. Revoke it by name.
revoke all on function public.route_board_week(date, date) from anon;
