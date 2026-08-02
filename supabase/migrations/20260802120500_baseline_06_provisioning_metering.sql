-- ============================================================================
-- Swimdata baseline 06 — TENANT PROVISIONING, METERING, ENTITLEMENTS
--
-- Pricing this implements (owner-set):
--   Route        free,      up to  20 properties,  photo app NOT included
--   Route Pro    $149/mo,   up to 400 properties,  photo app +$30/mo add-on
--   Route Scale  $400/mo,   unlimited
-- Unlimited users on every tier — per-seat pricing punishes pool companies,
-- who run many low-wage techs.
-- ============================================================================

-- Immutable metering ledger. APPEND-ONLY and never recomputed: recomputing
-- historical usage from mutable visit data after a tenant disputes an invoice
-- is a nightmare, and a tenant deleting old visits must not retroactively
-- reduce a bill they already paid.
create table public.billable_property_months (
  id uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  property_id uuid not null,
  period_month date not null,
  first_completed_visit_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  unique (company_id, property_id, period_month)
);
comment on table public.billable_property_months is
  'Append-only usage ledger: one row per property with >=1 completed visit in a calendar month. Visiting a pool four times in a month bills once.';

alter table public.billable_property_months enable row level security;
alter table public.billable_property_months force row level security;
create policy tenant_all on public.billable_property_months for select to authenticated
  using (company_id = (select public.auth_company_id()));
create index bpm_company_period_idx on public.billable_property_months (company_id, period_month);

-- Recorded as work happens, so the ledger is a byproduct of real activity and
-- cannot drift from it.
create or replace function public.record_billable_property_month()
returns trigger language plpgsql security definer set search_path = '' as $fn$
begin
  if new.status = 'completed' and (old.status is distinct from 'completed') then
    insert into public.billable_property_months
      (company_id, property_id, period_month, first_completed_visit_at)
    values (new.company_id, new.property_id,
            date_trunc('month', new.scheduled_date)::date,
            coalesce(new.completed_at, now()))
    on conflict (company_id, property_id, period_month) do nothing;
  end if;
  return new;
end $fn$;
revoke all on function public.record_billable_property_month() from public, anon, authenticated;

create trigger record_billable_month after insert or update of status on public.visits
  for each row execute function public.record_billable_property_month();

create table public.tenant_usage (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  period_month date not null,
  metric text not null,
  quantity integer not null default 0,
  unique (company_id, period_month, metric)
);
alter table public.tenant_usage enable row level security;
alter table public.tenant_usage force row level security;
create policy tenant_all on public.tenant_usage for select to authenticated
  using (company_id = (select public.auth_company_id()));

create or replace function public.plan_property_limit(_plan text)
returns integer language sql immutable set search_path = '' as $fn$
  select case _plan
    when 'route'       then 20
    when 'route_pro'   then 400
    when 'route_scale' then null   -- unlimited
  end
$fn$;
revoke all on function public.plan_property_limit(text) from anon;

create or replace function public.has_entitlement(_feature text)
returns boolean language sql stable set search_path = '' as $fn$
  select case _feature
    -- The photo module is the one paid add-on.
    when 'photo_app' then exists (
      select 1 from public.companies c
       where c.id = public.auth_company_id()
         and (c.addon_photo_app or c.plan = 'route_scale'))
    -- Everything operational is on every tier, by design: routes, chemistry,
    -- LSI, quotes, invoicing, reporting and the API. Deliberately the inverse
    -- of Skimmer, whose entry tier excludes most of them.
    else exists (select 1 from public.companies c
                  where c.id = public.auth_company_id()
                    and c.status in ('trialing','active','past_due'))
  end
$fn$;
comment on function public.has_entitlement(text) is
  'past_due still READS: degrade gracefully, never lock a business out of its own routes over a billing hiccup.';

-- ---------------------------------------------------------------------------
-- create_company() — provisioning. Seeds config plus starter catalogs so a new
-- tenant is useful on day one rather than staring at an empty chemistry list.
-- ---------------------------------------------------------------------------
create or replace function public.create_company(
  _name text, _slug text, _owner_user_id uuid, _timezone text default 'America/New_York'
) returns uuid language plpgsql security definer set search_path = '' as $fn$
declare co uuid; tpl uuid;
begin
  insert into public.companies (name, slug, timezone, status, trial_ends_at)
    values (_name, _slug, _timezone, 'trialing', now() + interval '30 days')
    returning id into co;

  insert into public.company_settings (company_id, company_name) values (co, _name);
  insert into public.document_settings (company_id) values (co);
  insert into public.email_send_state  (company_id) values (co);

  insert into public.profiles (id, company_id, full_name, role, record_scope)
    values (_owner_user_id, co, _name || ' Owner', 'owner', 'all')
  on conflict (id) do update
    set company_id = excluded.company_id, role = 'owner', record_scope = 'all';

  -- Chemistry catalog. Picklists where a tech should scroll rather than type:
  -- that is what makes a 20-30 second stop possible, and what makes trend
  -- charts and out-of-range alerts computable at all.
  insert into public.reading_definitions
    (company_id, code, label, kind, unit, target_min, target_max, sort_order) values
    (co,'fc','Free Chlorine','numeric','ppm', 1, 4, 10),
    (co,'tc','Total Chlorine','numeric','ppm', 1, 4, 20),
    (co,'ph','pH','numeric', null, 7.2, 7.8, 30),
    (co,'ta','Total Alkalinity','numeric','ppm', 80, 120, 40),
    (co,'ch','Calcium Hardness','numeric','ppm', 200, 400, 50),
    (co,'cya','Cyanuric Acid','numeric','ppm', 30, 50, 60),
    (co,'salt','Salt','numeric','ppm', 2700, 3400, 70),
    (co,'temp','Water Temp','numeric','F', null, null, 80),
    (co,'phos','Phosphates','numeric','ppb', null, 100, 90);
  insert into public.reading_definitions
    (company_id, code, label, kind, allowed_values, default_value, sort_order) values
    (co,'water_clarity','Water Clarity','picklist',
       array['Clear','Slightly Cloudy','Cloudy','Green'],'Clear',100),
    (co,'basket_cleaned','Baskets Cleaned','boolean', null, null, 110);

  insert into public.dosage_definitions (company_id, code, label, unit, sort_order) values
    (co,'cal_hypo','Cal-Hypo 73%','lb',10),
    (co,'liquid_chlorine','Liquid Chlorine 12.5%','gal',20),
    (co,'muriatic','Muriatic Acid','gal',30),
    (co,'soda_ash','Soda Ash','lb',40),
    (co,'sodium_bicarb','Sodium Bicarbonate','lb',50),
    (co,'stabilizer','Stabilizer (CYA)','lb',60),
    (co,'cal_chloride','Calcium Chloride','lb',70),
    (co,'algaecide','Algaecide','oz',80),
    (co,'salt_bag','Salt (40 lb bag)','bag',90),
    (co,'tabs','Chlorine Tabs 3in','lb',100);

  insert into public.expense_categories (company_id, name) values
    (co,'Chemicals'),(co,'Fuel'),(co,'Parts & Equipment'),
    (co,'Vehicle Maintenance'),(co,'Tools'),(co,'Other');

  insert into public.products_services (company_id, name, kind, unit_price_cents) values
    (co,'Monthly Pool Service','service', 0),
    (co,'Filter Clean','service', 12500),
    (co,'Service Call','service', 9500),
    (co,'Green Pool Recovery','service', 45000);

  insert into public.checklist_templates (company_id, name)
    values (co,'Standard Service Stop') returning id into tpl;
  insert into public.checklist_items (company_id, template_id, label, required, sort_order) values
    (co,tpl,'Test and balance water', true, 10),
    (co,tpl,'Brush walls and steps', false, 20),
    (co,tpl,'Skim surface', false, 30),
    (co,tpl,'Empty skimmer and pump baskets', true, 40),
    (co,tpl,'Vacuum as needed', false, 50),
    (co,tpl,'Check equipment operation', true, 60),
    (co,tpl,'Check filter pressure', false, 70);

  return co;
end $fn$;
revoke all on function public.create_company(text, text, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- FK covering indexes. Without them a parent delete sequentially scans the
-- child and FK joins cannot use an index. Generated, so none is missed.
-- ---------------------------------------------------------------------------
do $$
declare rec record; idx_name text;
begin
  for rec in
    select c.conrelid::regclass::text as tbl,
           string_agg(quote_ident(a.attname), ', ' order by k.ord) as collist,
           replace(c.conname, '_fkey', '') as base
      from pg_constraint c
      cross join lateral unnest(c.conkey) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace
     group by c.oid, c.conrelid, c.conname
  loop
    idx_name := left(rec.base || '_idx', 63);
    if not exists (
      select 1 from pg_indexes
       where schemaname='public' and tablename = split_part(rec.tbl,'.',1)
         and indexdef like '%(' || rec.collist || '%'
    ) then
      begin
        execute format('create index if not exists %I on %s (%s)', idx_name, rec.tbl, rec.collist);
      exception when others then null;
      end;
    end if;
  end loop;
end $$;
