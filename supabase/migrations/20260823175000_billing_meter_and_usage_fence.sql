-- Two billing defects, fixed together because they touch the same view.
--
-- 1. CROSS-TENANT LEAK. v_company_usage had no security_invoker option, so it
--    ran with its OWNER's rights and bypassed RLS on `companies`. Granted to
--    `authenticated`, that exposed every tenant's plan, subscription status,
--    trial end date, pool count and user count to anyone with any login.
--    Proven: selecting it as `authenticated` with no JWT returned ALL rows.
--    The Billing tab's .eq("company_id", ...) is a client-side convenience,
--    never a boundary -- the same endpoint answers without it.
--
-- 2. THE BILLING METER COUNTED INACTIVE POOLS. v_company_usage.pool_count and
--    enforce_pool_limit() each counted bodies_of_water independently, both with
--    no active filter, while user_count in the SAME view did filter. A pool
--    closed for the season kept being billed and kept consuming plan quota, and
--    pools on a deactivated property counted too.
--
-- Both counts now route through one function so they cannot drift. The failure
-- mode of two copies is ugly: the tab reads "48 / 50" while the insert is
-- rejected for being at the cap, with nothing on screen explaining it.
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
  -- Defence in depth. The grants below are the real control; this stops a
  -- future caller from being handed EXECUTE and reading another tenant.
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

-- No API role calls this: only the view and the enforce_pool_limit trigger do,
-- both as definer, which does not consult these grants. Removing the capability
-- beats guarding it -- a guard with three call-path branches has somewhere to
-- hide a mistake.
revoke all on function public.company_pool_count(uuid) from public;
revoke all on function public.company_pool_count(uuid) from anon;
revoke all on function public.company_pool_count(uuid) from authenticated;

-- Definer view carrying its own tenant predicate. A client cannot remove it --
-- PostgREST ANDs its filters on top of the view body.
-- pool_count stays bigint: CREATE OR REPLACE VIEW cannot change a column type.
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

-- Enforcement reads the same count, so cap and display cannot disagree.
create or replace function public.enforce_pool_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_plan   text;
  v_limit  integer;
  v_count  integer;
begin
  select c.plan into v_plan from public.companies c where c.id = new.company_id;
  v_limit := public.plan_pool_limit(v_plan);
  if v_limit is null then
    return new;
  end if;

  v_count := public.company_pool_count(new.company_id);

  if v_count >= v_limit then
    raise exception
      'Plan limit reached: the % plan includes % pools. Upgrade to add more.',
      v_plan, v_limit
      using errcode = 'check_violation',
            hint    = 'https://www.onepolerapp.com/pricing';
  end if;

  return new;
end
$function$;
