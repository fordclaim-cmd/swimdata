-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182745 as "port_rpcs_08_sync_issues_and_health".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 8 — route sync diagnostics.
-- The tenant id is taken as a scalar subquery rather than a comma-joined CTE:
-- mixing `FROM a, cte LEFT JOIN b ON b.x = a.x` binds the LEFT JOIN to the CTE
-- and Postgres rejects the reference to `a`.

create or replace function public.route_sync_issues()
returns table (
  location_id uuid, location_name text, customer_name text, location_active boolean,
  visit_agent_id uuid, visit_agent_name text, visit_count integer, visit_days integer[],
  next_visit_date date, assignment_id uuid, assignment_agent_id uuid,
  assignment_agent_name text, assignment_day integer, reason text
)
language sql
stable
security definer
set search_path = public
as $$
  with bad as (
    select v.*
    from public.visits v
    where v.company_id = (select public.auth_company_id())
      and v.scheduled_date between current_date - 7 and current_date + 21
      and v.status <> 'cancelled'::visit_status
      and v.agent_id is not null
      and v.job_id is null
      and not exists (
        select 1 from public.route_assignments ra
        where ra.company_id = (select public.auth_company_id())
          and ra.property_id = v.property_id
          and ra.active
          and ra.agent_id = v.agent_id)
  ),
  grouped as (
    select b.property_id, b.agent_id, count(*)::int as visit_count,
           array_agg(distinct extract(dow from b.scheduled_date)::int
                     order by extract(dow from b.scheduled_date)::int) as visit_days,
           min(b.scheduled_date) as next_visit_date
    from bad b group by b.property_id, b.agent_id
  )
  select
    g.property_id,
    coalesce(nullif(btrim(p.nickname),''), p.line1),
    c.name,
    coalesce(p.active, false),
    g.agent_id,
    vp.full_name,
    g.visit_count,
    g.visit_days,
    g.next_visit_date,
    ra.id,
    ra.agent_id,
    ap.full_name,
    ra.day_of_week::int,
    case
      when coalesce(p.active, false) = false then 'inactive_pool'
      when ra.id is null        then 'no_assignment'
      when ra.agent_id is null  then 'no_tech'
      else 'different_tech'
    end
  from grouped g
  join public.properties p
    on p.id = g.property_id and p.company_id = (select public.auth_company_id())
  left join public.customers c on c.id = p.customer_id
  left join public.profiles vp on vp.id = g.agent_id
  left join lateral (
    select r.* from public.route_assignments r
    where r.property_id = g.property_id
      and r.company_id = (select public.auth_company_id())
      and r.active
    order by r.updated_at desc, r.created_at desc limit 1
  ) ra on true
  left join public.profiles ap on ap.id = ra.agent_id
  where public.has_company_role(array['owner','dispatcher'])
  order by vp.full_name nulls last, 2;
$$;

-- REPLACED, not ported. The legacy harness INSERTED throwaway
-- locations/assignments/visits, asserted on the triggers, then deleted them.
-- Run against a live tenant that writes junk into a real pool company's data,
-- and leaves it there if it fails part-way. This asserts the same invariants
-- by inspecting real rows, read-only, inside the caller's tenant.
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
    select 'one active route assignment per pool',
           count(*) = 0,
           case when count(*) = 0 then 'no duplicates'
                else count(*)::text || ' pool(s) with more than one active assignment' end
    from (
      select ra.property_id
      from public.route_assignments ra
      where ra.company_id = (select public.auth_company_id()) and ra.active
      group by ra.property_id having count(*) > 1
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
$$;

revoke execute on function public.route_sync_issues()                  from anon;
revoke execute on function public.run_route_trigger_regression_tests() from anon;
grant  execute on function public.route_sync_issues()                  to authenticated, service_role;
grant  execute on function public.run_route_trigger_regression_tests() to authenticated, service_role;
