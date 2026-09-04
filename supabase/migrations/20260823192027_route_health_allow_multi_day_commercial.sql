-- Corrects an assumption baked into the route health check.
--
-- It asserted "one active route assignment per pool". That is true of a
-- residential weekly account and FALSE of a commercial one: route_assignments
-- carries a single day_of_week, so a condo or hotel serviced Mon/Wed/Fri is
-- modelled as THREE active assignments on the same property, each weekly. That
-- is the correct model -- visits link to route_assignment_id, so each service
-- day gets its own stop, its own route_order and its own visit series.
--
-- The real invariant is one active assignment per property PER SERVICE DAY:
-- two assignments for the same property on the same weekday would generate
-- duplicate visits and collide on visits_assignment_date_uk.
create or replace function public.run_route_trigger_regression_tests()
returns table(test_name text, passed boolean, detail text)
language sql
stable
security definer
set search_path = public
as $$
  select * from (
    select 'scheduled visits linked to a live assignment'::text as test_name,
           count(*) = 0 as passed,
           case when count(*) = 0 then 'all linked'
                else count(*)::text || ' scheduled visit(s) orphaned or pointing at an inactive assignment' end as detail
    from public.visits v
    left join public.route_assignments ra on ra.id = v.route_assignment_id
    where v.company_id = (select public.auth_company_id())
      and v.status = 'scheduled'::visit_status
      and v.scheduled_date >= current_date
      and (v.route_assignment_id is null or ra.id is null or coalesce(ra.active,true) = false)

    union all
    select 'visit technician matches assignment',
           count(*) = 0,
           case when count(*) = 0 then 'all consistent'
                else count(*)::text || ' scheduled visit(s) assigned to a different tech than their route' end
    from public.visits v
    join public.route_assignments ra on ra.id = v.route_assignment_id
    where v.company_id = (select public.auth_company_id())
      and v.status = 'scheduled'::visit_status
      and v.scheduled_date >= current_date
      and v.agent_id is distinct from ra.agent_id

    union all
    select 'visit weekday matches assignment day',
           count(*) = 0,
           case when count(*) = 0 then 'all on the right weekday'
                else count(*)::text || ' scheduled visit(s) on the wrong weekday for their route' end
    from public.visits v
    join public.route_assignments ra on ra.id = v.route_assignment_id
    where v.company_id = (select public.auth_company_id())
      and v.status = 'scheduled'::visit_status
      and v.scheduled_date >= current_date
      and extract(dow from v.scheduled_date)::int is distinct from ra.day_of_week::int

    union all
    -- Multi-day commercial accounts are EXPECTED to have several active
    -- assignments; what must never happen is two on the same weekday.
    select 'one active route stop per pool per service day',
           count(*) = 0,
           case when count(*) = 0 then 'no duplicate service days'
                else count(*)::text || ' pool/day combination(s) with more than one active stop' end
    from (
      select ra.property_id, ra.day_of_week
      from public.route_assignments ra
      where ra.company_id = (select public.auth_company_id()) and ra.active
      group by ra.property_id, ra.day_of_week having count(*) > 1
    ) d

    union all
    select 'active routes have a pool to service',
           count(*) = 0,
           case when count(*) = 0 then 'all serviceable'
                else count(*)::text || ' active route stop(s) whose property has no active body of water' end
    from public.route_assignments ra
    where ra.company_id = (select public.auth_company_id()) and ra.active
      and not exists (
        select 1 from public.bodies_of_water b
        where b.property_id = ra.property_id and b.active)
  ) t
  where public.has_company_role(array['owner','dispatcher']);
$$;;
