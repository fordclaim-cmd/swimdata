-- ============================================================================
-- Undo for seed-volume-book.sql. RUN BY HAND. Removes every seeded row from
-- the QA tenant and puts the plan back where it was.
-- ============================================================================
--
-- The handles are deliberately plain data, not functions: a seeded customer
-- carries the tag 'seed:volume' and a seeded property's property_code starts
-- 'SV-'. That means this file still works if the seed_volume schema has already
-- been dropped, or if the generator file is gone entirely.
--
-- Order matters. invoices/jobs/quotes/payments hold ON DELETE RESTRICT foreign
-- keys to customers, so the paperwork has to go before the people. Pools are
-- NOT deleted directly: prevent_last_body_of_water_delete() would refuse the
-- last one on a property, so they are allowed to cascade off the property.
--
-- Safe to re-run; every statement is a no-op once its rows are gone.
-- ============================================================================

do $$
declare
  v_company uuid := 'b3e9ffcb-5f2f-43bd-a2de-01b3b3698833';
  v_plan    text;
  v_props   uuid[];
  v_custs   uuid[];
  n         bigint;
begin
  if not exists (select 1 from public.companies c where c.id = v_company and c.name = 'My Pool Company') then
    raise exception 'teardown target % is not the QA tenant -- refusing to delete', v_company
      using errcode = 'insufficient_privilege';
  end if;

  select array_agg(id) into v_custs
    from public.customers
   where company_id = v_company and tags @> array['seed:volume'];

  if v_custs is null then
    raise notice 'nothing tagged seed:volume -- nothing to remove';
    v_custs := array[]::uuid[];
  end if;

  select array_agg(id) into v_props
    from public.properties
   where company_id = v_company
     and (customer_id = any (v_custs) or property_code like 'SV-%');
  v_props := coalesce(v_props, array[]::uuid[]);

  delete from public.payments           where company_id = v_company and customer_id = any (v_custs);
  get diagnostics n = row_count; raise notice 'payments: %', n;

  delete from public.invoice_line_items where company_id = v_company
     and invoice_id in (select id from public.invoices where company_id = v_company and customer_id = any (v_custs));
  get diagnostics n = row_count; raise notice 'invoice_line_items: %', n;

  delete from public.invoices           where company_id = v_company and customer_id = any (v_custs);
  get diagnostics n = row_count; raise notice 'invoices: %', n;

  delete from public.jobs               where company_id = v_company and customer_id = any (v_custs);
  get diagnostics n = row_count; raise notice 'jobs: %', n;

  delete from public.quote_line_items   where company_id = v_company
     and quote_id in (select id from public.quotes where company_id = v_company and customer_id = any (v_custs));
  get diagnostics n = row_count; raise notice 'quote_line_items: %', n;

  delete from public.quotes             where company_id = v_company and customer_id = any (v_custs);
  get diagnostics n = row_count; raise notice 'quotes: %', n;

  delete from public.work_orders        where company_id = v_company and customer_id = any (v_custs);
  get diagnostics n = row_count; raise notice 'work_orders: %', n;

  delete from public.tasks              where company_id = v_company and customer_id = any (v_custs);

  delete from public.visits             where company_id = v_company and property_id = any (v_props);
  get diagnostics n = row_count; raise notice 'visits: %', n;

  delete from public.route_assignments  where company_id = v_company and property_id = any (v_props);
  get diagnostics n = row_count; raise notice 'route_assignments: %', n;

  delete from public.service_agreements where company_id = v_company and property_id = any (v_props);
  get diagnostics n = row_count; raise notice 'service_agreements: %', n;

  -- Metering rows the completed visits produced. No FK to properties, so they
  -- have to be named explicitly or they outlive everything else.
  delete from public.billable_property_months where company_id = v_company and property_id = any (v_props);
  get diagnostics n = row_count; raise notice 'billable_property_months: %', n;

  -- Pools/spas ride along on the property cascade.
  delete from public.properties         where company_id = v_company and id = any (v_props);
  get diagnostics n = row_count; raise notice 'properties (+ their bodies_of_water): %', n;

  delete from public.customers          where company_id = v_company and id = any (v_custs);
  get diagnostics n = row_count; raise notice 'customers: %', n;

  select v into v_plan from seed_volume.meta where k = 'plan_before_seed';
  if v_plan is not null then
    update public.companies set plan = v_plan where id = v_company;
    raise notice 'plan restored to %', v_plan;
  end if;
end $$;

-- Generators and their bookkeeping. Drop last: the plan restore above reads it.
drop schema if exists seed_volume cascade;
