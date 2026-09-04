-- Close the leak by removing the capability rather than guarding it.
--
-- Previous attempt used security_invoker = on, which fixed the view but forced
-- `authenticated` to hold EXECUTE on company_pool_count -- a SECURITY DEFINER
-- function taking a company id as an argument. Guarding that from the inside
-- meant reasoning about JWT-present / service-role / in-database call paths,
-- and a guard with three branches is a guard with somewhere to hide a mistake.
--
-- Nothing in application code calls company_pool_count; only this view and the
-- enforce_pool_limit trigger do, both of which run as definer. So the function
-- simply stops being reachable from the API, and the view carries an explicit
-- tenant predicate that a client cannot remove (PostgREST ANDs its filters on
-- top of the view body).
alter view public.v_company_usage reset (security_invoker);

create or replace view public.v_company_usage as
select c.id as company_id,
       c.plan,
       c.status,
       c.trial_ends_at,
       c.current_period_end,
       public.plan_pool_limit(c.plan)          as pool_limit,
       public.company_pool_count(c.id)::bigint as pool_count,
       (select count(*) from public.profiles p
         where p.company_id = c.id and p.active is distinct from false) as user_count
from public.companies c
where c.id = public.auth_company_id();

-- No API role may call this directly. The view and the trigger reach it as
-- definer, which does not consult these grants.
revoke all on function public.company_pool_count(uuid) from public;
revoke all on function public.company_pool_count(uuid) from anon;
revoke all on function public.company_pool_count(uuid) from authenticated;;
