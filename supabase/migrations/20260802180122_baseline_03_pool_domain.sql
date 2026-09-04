-- ============================================================================
-- Swimdata baseline 03 — THE POOL DOMAIN CORE
--
--   Customer -> Property -> Body of Water
--                  |            ^
--                  |            | readings & dosages key on (visit, body)
--        Service Agreement      |
--                  |            |
--          Route Assignment ----+
--                  |
--                Visit  (one arrival at one PROPERTY, not one per vessel)
--
-- The visit is on the PROPERTY. A property with a pool and a spa is ONE stop
-- with TWO chemistry tabs. Chemistry is on the BODY OF WATER, because gallons
-- is the denominator of every dose and an LSI sized for a 16,500 gal pool is
-- meaningless applied to a 425 gal spa.
--
-- All money is integer CENTS with a _cents suffix, so the unit is visible at
-- every call site and the compiler flags every read when a column is renamed.
-- ============================================================================

create type public.customer_status  as enum ('lead','active','archived');
create type public.body_kind        as enum ('pool','spa','water_feature');
create type public.gallons_source   as enum ('measured','estimated_manual','estimated_ai');
create type public.rate_type        as enum ('per_stop','per_month','per_month_plus_chems','chems_included');
create type public.visit_frequency  as enum ('weekly','twice_weekly','biweekly','monthly','custom');
create type public.agreement_status as enum ('active','paused','cancelled');
create type public.visit_status     as enum ('scheduled','in_progress','completed','skipped','cancelled');
create type public.visit_type       as enum ('recurring','one_off','callback');
create type public.reading_kind     as enum ('numeric','picklist','boolean','text');

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  business_name text, email citext, phone text, alt_phone text,
  billing_line1 text, billing_line2 text, billing_city text,
  billing_state text, billing_postal_code text,
  customer_code text,
  status public.customer_status not null default 'lead',
  lead_pipeline_status text, lead_source text,
  tags text[] not null default '{}',
  -- Pre-qualification guesses captured at lead time. Deliberately a blob and
  -- NOT columns: a second source of truth for pool_type is how the dosing
  -- engine ends up dosing off a salesperson's estimate.
  lead_details jsonb not null default '{}'::jsonb,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.customer_contacts (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  name text not null, role text, email citext, phone text,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);

-- THE SERVICE ADDRESS. Routing unit, tax unit, and Swimdata's metering unit.
-- Rate and cadence deliberately do NOT live here — they live on the agreement.
create table public.properties (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  nickname text,
  line1 text not null, line2 text, city text, state text, postal_code text,
  latitude double precision, longitude double precision,
  gate_code text, access_notes text, property_code text, tax_group text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.properties is
  'The service address. One arrival = one property. Renamed from single-tenant "locations".';
comment on column public.properties.gate_code is
  'Physical access credential to a customer home. Never cache client-side; clear on sign-out.';

-- THE VESSEL. Anchor for all chemistry, dosing and LSI.
create table public.bodies_of_water (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  name text not null default 'Pool',
  kind public.body_kind not null default 'pool',
  -- NOT NULL on purpose: gallons is the denominator of every dosage and LSI
  -- calculation. A nullable column means the feature silently fails for an
  -- unknown subset of records, which is worse than not shipping it.
  gallons integer not null check (gallons > 0),
  gallons_source public.gallons_source not null default 'estimated_manual',
  gallons_confidence numeric(3,2) check (gallons_confidence between 0 and 1),
  surface_type text, sanitizer_type text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on column public.bodies_of_water.gallons_source is
  'Provenance for the volume. AI estimates stay auditable rather than silently wrong.';

-- THE CONTRACT: what we agreed to service, at what price, on what cadence.
create table public.service_agreements (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  property_id uuid not null references public.properties(id) on delete restrict,
  rate_cents integer not null default 0 check (rate_cents >= 0),
  rate_type public.rate_type not null default 'per_month',
  frequency public.visit_frequency not null default 'weekly',
  bill_in_advance boolean not null default false,
  autopay_enabled boolean not null default false,
  status public.agreement_status not null default 'active',
  start_date date not null default current_date,
  end_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agreement_dates_ordered check (end_date is null or end_date >= start_date),
  constraint chems_bill_in_arrears check (not (bill_in_advance and rate_type = 'per_month_plus_chems'))
);
comment on constraint chems_bill_in_arrears on public.service_agreements is
  'You cannot bill for chemicals you have not yet poured.';

-- THE RECURRENCE RULE, separate from the visits it generates.
-- A Tue+Thu property is TWO rows.
create table public.route_assignments (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  service_agreement_id uuid references public.service_agreements(id) on delete set null,
  agent_id uuid references public.profiles(id) on delete set null,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  route_order integer not null default 0,
  frequency public.visit_frequency not null default 'weekly',
  cadence_anchor_date date,
  active boolean not null default true,
  start_date date not null default current_date,
  end_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assignment_dates_ordered check (end_date is null or end_date >= start_date)
);
comment on column public.route_assignments.route_order is
  'Persisted, and survives reassignment to another day or tech.';

-- ONE ARRIVAL AT ONE PROPERTY.
create table public.visits (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  route_assignment_id uuid references public.route_assignments(id) on delete set null,
  service_agreement_id uuid references public.service_agreements(id) on delete set null,
  -- Nullable: an unassigned visit is a real state (backlog, unrouted one-off).
  agent_id uuid references public.profiles(id) on delete set null,
  scheduled_date date not null,
  status public.visit_status not null default 'scheduled',
  visit_type public.visit_type not null default 'recurring',
  started_at timestamptz, completed_at timestamptz, duration_minutes integer,
  tech_notes text, office_notes text,
  client_uuid uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on column public.visits.client_uuid is
  'Client-generated idempotency key for offline sync. Replays upsert instead of duplicating a stop.';

-- Chemistry: tenant-configurable catalog, values keyed to (visit, body).
create table public.reading_definitions (
  id uuid primary key default gen_random_uuid(),
  code text not null, label text not null,
  kind public.reading_kind not null default 'numeric',
  unit text,
  -- Pre-approved values a tech scrolls rather than types. This is what makes a
  -- 20-30 second stop possible, and what makes trend charts and out-of-range
  -- alerts computable at all.
  allowed_values text[], default_value text,
  target_min numeric, target_max numeric,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.readings (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits(id) on delete cascade,
  body_of_water_id uuid not null references public.bodies_of_water(id) on delete cascade,
  definition_id uuid not null references public.reading_definitions(id) on delete restrict,
  value_numeric numeric, value_text text,
  recorded_at timestamptz not null default now(),
  recorded_by uuid references public.profiles(id) on delete set null,
  unique (visit_id, body_of_water_id, definition_id)
);

-- THE CHEMICAL-TO-REVENUE BRIDGE: because cost and price sit on the catalog
-- row, one tap logs chemistry, records COGS and creates a billable line item.
create table public.dosage_definitions (
  id uuid primary key default gen_random_uuid(),
  code text not null, label text not null,
  unit text not null default 'lb',
  unit_cost_cents integer not null default 0 check (unit_cost_cents >= 0),
  unit_price_cents integer not null default 0 check (unit_price_cents >= 0),
  taxable boolean not null default true,
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.dosages (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits(id) on delete cascade,
  body_of_water_id uuid not null references public.bodies_of_water(id) on delete cascade,
  definition_id uuid not null references public.dosage_definitions(id) on delete restrict,
  quantity numeric not null check (quantity > 0),
  unit_cost_cents integer not null default 0,
  unit_price_cents integer not null default 0,
  billable boolean not null default true,
  invoiced_at timestamptz,
  recorded_at timestamptz not null default now(),
  recorded_by uuid references public.profiles(id) on delete set null
);
comment on column public.dosages.unit_price_cents is
  'Snapshot, not a lookup. Historical billing must not move when the catalog changes.';

create table public.equipment (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  -- Optional on purpose, diverging from Skimmer: a shared pad serving a pool
  -- and an attached spa is common, and forcing a vessel writes a lie.
  body_of_water_id uuid references public.bodies_of_water(id) on delete set null,
  category text, manufacturer text, model text, serial_number text,
  installed_on date, warranty_until date,
  status text not null default 'active', notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Money-bearing tables get the RESTRICTIVE fence.
select public.tenantize('customers',          true);
select public.tenantize('customer_contacts');
select public.tenantize('properties');
select public.tenantize('bodies_of_water');
select public.tenantize('service_agreements', true);
select public.tenantize('route_assignments');
select public.tenantize('visits');
select public.tenantize('reading_definitions');
select public.tenantize('readings');
select public.tenantize('dosage_definitions', true);
select public.tenantize('dosages',            true);
select public.tenantize('equipment');

-- ---------------------------------------------------------------------------
-- COMPOSITE FKs. RLS controls what you can READ; it does nothing to stop a
-- service-role write from stapling tenant A's property onto tenant B's row.
-- On an empty database these are one line each. Later they are hours of locking.
-- ---------------------------------------------------------------------------
alter table public.properties drop constraint properties_customer_id_fkey;
alter table public.properties add constraint properties_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;

alter table public.customer_contacts drop constraint customer_contacts_customer_id_fkey;
alter table public.customer_contacts add constraint contacts_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete cascade;

alter table public.bodies_of_water drop constraint bodies_of_water_property_id_fkey;
alter table public.bodies_of_water add constraint bow_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

alter table public.service_agreements drop constraint service_agreements_customer_id_fkey;
alter table public.service_agreements add constraint agreement_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;
alter table public.service_agreements drop constraint service_agreements_property_id_fkey;
alter table public.service_agreements add constraint agreement_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete restrict;

alter table public.route_assignments drop constraint route_assignments_property_id_fkey;
alter table public.route_assignments add constraint assignment_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

alter table public.visits drop constraint visits_property_id_fkey;
alter table public.visits add constraint visits_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

alter table public.readings drop constraint readings_body_of_water_id_fkey;
alter table public.readings add constraint readings_body_same_tenant
  foreign key (company_id, body_of_water_id) references public.bodies_of_water(company_id, id) on delete cascade;
alter table public.readings drop constraint readings_visit_id_fkey;
alter table public.readings add constraint readings_visit_same_tenant
  foreign key (company_id, visit_id) references public.visits(company_id, id) on delete cascade;

alter table public.dosages drop constraint dosages_body_of_water_id_fkey;
alter table public.dosages add constraint dosages_body_same_tenant
  foreign key (company_id, body_of_water_id) references public.bodies_of_water(company_id, id) on delete cascade;
alter table public.dosages drop constraint dosages_visit_id_fkey;
alter table public.dosages add constraint dosages_visit_same_tenant
  foreign key (company_id, visit_id) references public.visits(company_id, id) on delete cascade;

alter table public.equipment drop constraint equipment_property_id_fkey;
alter table public.equipment add constraint equipment_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

-- ---------------------------------------------------------------------------
-- PER-TENANT uniqueness and hot-path indexes.
-- ---------------------------------------------------------------------------
create unique index customers_company_email_uk on public.customers (company_id, email) where email is not null;
create unique index customers_company_code_uk  on public.customers (company_id, customer_code) where customer_code is not null;
create index customers_company_status_idx on public.customers (company_id, status);
create index customers_company_name_idx   on public.customers (company_id, lower(btrim(name)));

create unique index properties_company_code_uk on public.properties (company_id, property_code) where property_code is not null;
create index properties_company_active_idx on public.properties (company_id, active);
create index properties_customer_idx on public.properties (company_id, customer_id);

create index bow_property_idx on public.bodies_of_water (company_id, property_id) where active;

create index agreements_property_idx on public.service_agreements (company_id, property_id) where status = 'active';
create index agreements_customer_idx on public.service_agreements (company_id, customer_id);

-- One active assignment per property per weekday: this is what stops a Tue+Thu
-- property silently becoming Tue+Tue.
create unique index assignments_unique_active_day
  on public.route_assignments (company_id, property_id, day_of_week) where active;
create index assignments_day_agent_idx
  on public.route_assignments (company_id, day_of_week, agent_id) where active;

create index visits_agent_date_idx  on public.visits (company_id, agent_id, scheduled_date);
create index visits_date_status_idx on public.visits (company_id, scheduled_date, status);
create index visits_property_idx    on public.visits (company_id, property_id, scheduled_date desc);
create unique index visits_client_uuid_uk on public.visits (company_id, client_uuid) where client_uuid is not null;
-- The nightly materializer must not create the same stop twice.
create unique index visits_assignment_date_uk
  on public.visits (company_id, route_assignment_id, scheduled_date) where route_assignment_id is not null;

create unique index reading_defs_company_code_uk on public.reading_definitions (company_id, code);
create unique index dosage_defs_company_code_uk  on public.dosage_definitions (company_id, code);
create index readings_body_time_idx on public.readings (company_id, body_of_water_id, recorded_at desc);
create index dosages_uninvoiced_idx on public.dosages (company_id, invoiced_at) where billable and invoiced_at is null;
create index equipment_serial_idx   on public.equipment (company_id, serial_number) where serial_number is not null;

create trigger touch_updated_at before update on public.customers          for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.properties         for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.bodies_of_water    for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.service_agreements for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.route_assignments  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.visits             for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.equipment          for each row execute function public.touch_updated_at();
