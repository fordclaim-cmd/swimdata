-- One definition of "how many pools is this company billed for".
--
-- Two places counted this independently -- v_company_usage.pool_count (what the
-- Billing tab shows) and enforce_pool_limit() (what blocks the next insert) --
-- and BOTH counted every row in bodies_of_water with no active filter. Two
-- problems:
--
-- 1. Deactivated pools were still billed and still consumed plan quota. A pool
--    closed for the season kept costing the customer. bodies_of_water HAS an
--    `active` column, and the sibling user_count in the same view already
--    filters on it -- an inconsistency inside one view, not a policy.
-- 2. Pools on a DEACTIVATED PROPERTY counted too, so switching off a whole
--    property did not reduce the bill.
--
-- Routing both through one function is the point. Independent copies of a
-- billing rule drift, and the failure mode is ugly: the tab reads "48 / 50"
-- while the insert is rejected for being at the cap.
create or replace function public.company_pool_count(p_company uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
  from public.bodies_of_water b
  join public.properties p on p.id = b.property_id
  where b.company_id = p_company
    and b.active is distinct from false
    and p.active is distinct from false;
$$;

revoke all on function public.company_pool_count(uuid) from public;
revoke all on function public.company_pool_count(uuid) from anon;
grant execute on function public.company_pool_count(uuid) to authenticated;

-- Cast to bigint: CREATE OR REPLACE VIEW cannot change an existing column's
-- type, and pool_count was already bigint from the previous count(*).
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
from public.companies c;

-- Enforcement reads the same count, so the cap and the display cannot disagree.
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
$function$;;
