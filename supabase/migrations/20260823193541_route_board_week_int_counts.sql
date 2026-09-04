-- count(*) is bigint, and PostgREST serialises bigint as a JSON *string* to
-- avoid precision loss. The board wants numbers, so cast in SQL rather than
-- coercing in the browser -- that keeps the generated TS type truthful.
-- Return type changes, so the old signature must be dropped first.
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
         count(*)::int                                       as total,
         (count(*) filter (where v.status = 'completed'))::int as completed
  from public.visits v
  where v.company_id = public.auth_company_id()
    and v.scheduled_date between _start and _end
    and v.status <> 'cancelled'
  group by v.agent_id, v.scheduled_date;
$$;

revoke all on function public.route_board_week(date, date) from public;
revoke all on function public.route_board_week(date, date) from anon;
grant execute on function public.route_board_week(date, date) to authenticated;;
