-- CROSS-TENANT LEAK: v_company_usage was readable in full by any signed-in user.
--
-- The view had no security_invoker option, so it ran with its OWNER's rights and
-- bypassed RLS on `companies` entirely. Granted to `authenticated`, that exposed
-- every tenant's plan, subscription status, trial end date, pool count and user
-- count to anyone with any login on the platform. Proven: selecting it as
-- `authenticated` with no JWT returned rows for ALL companies.
--
-- The Billing tab filtered with .eq("company_id", ...) in the browser, which is
-- a convenience, never a boundary -- the same endpoint answers without it.
--
-- security_invoker = on makes the existing RLS fence on `companies` apply, which
-- is the same posture the compat views in this schema already use.
alter view public.v_company_usage set (security_invoker = on);

-- company_pool_count is SECURITY DEFINER and takes a company id as an argument,
-- so on its own it would answer for ANY tenant. Under security_invoker the view
-- calls it as the caller, so `authenticated` needs EXECUTE -- meaning the guard
-- has to live inside the function rather than in the grant.
--
-- A null tenant means service-role/internal execution (the enforce_pool_limit
-- trigger), which legitimately counts for a company other than "the caller's".
create or replace function public.company_pool_count(p_company uuid)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_caller uuid := public.auth_company_id();
  v_count  integer;
begin
  if v_caller is not null and p_company is distinct from v_caller then
    raise exception 'cross-tenant read rejected: caller tenant is %, asked for %',
      v_caller, p_company
      using errcode = 'insufficient_privilege';
  end if;

  select count(*)::int into v_count
  from public.bodies_of_water b
  join public.properties p on p.id = b.property_id
  where b.company_id = p_company
    and b.active is distinct from false
    and p.active is distinct from false;

  return v_count;
end;
$$;

revoke all on function public.company_pool_count(uuid) from public;
revoke all on function public.company_pool_count(uuid) from anon;
grant execute on function public.company_pool_count(uuid) to authenticated;;
