-- ============================================================================
-- Swimdata baseline 04 — WORK AND MONEY
-- Request -> Quote -> Job -> Invoice -> Payment, plus catalog and expenses.
-- Document numbers are PER TENANT. A global sequence means tenant A sees
-- invoice #1 and tenant B sees #2 — and you do not get to renumber live invoices.
-- ============================================================================

create type public.request_status as enum ('new','triaged','scheduled','converted','closed','cancelled');
create type public.quote_status   as enum ('draft','sent','viewed','approved','declined','expired','converted');
create type public.job_status     as enum ('unscheduled','scheduled','in_progress','complete','invoiced','cancelled');
create type public.job_priority   as enum ('low','normal','high','urgent');
create type public.invoice_status as enum ('draft','sent','partial','paid','void','bad_debt');
create type public.payment_method as enum ('card','ach','cash','check','other');
create type public.payment_status as enum ('pending','succeeded','failed','refunded','partially_refunded');
create type public.sub_status     as enum ('active','past_due','paused','cancelled');

create table public.document_counters (
  company_id uuid not null references public.companies(id) on delete cascade,
  doc_type   text not null,
  next_value integer not null default 1,
  primary key (company_id, doc_type)
);
alter table public.document_counters enable row level security;
alter table public.document_counters force row level security;
create policy tenant_all on public.document_counters for select to authenticated
  using (company_id = (select public.auth_company_id()));

-- Allocated under a transaction-scoped advisory lock so concurrent issues
-- serialize per (company, doc type) without blocking other tenants.
create or replace function public.next_document_number(_company uuid, _doc_type text)
returns integer language plpgsql security definer set search_path = '' as $fn$
declare v integer;
begin
  perform pg_advisory_xact_lock(hashtext(_company::text || ':' || _doc_type));
  insert into public.document_counters (company_id, doc_type, next_value)
    values (_company, _doc_type, 1)
  on conflict (company_id, doc_type) do nothing;
  update public.document_counters set next_value = next_value + 1
   where company_id = _company and doc_type = _doc_type
  returning next_value - 1 into v;
  return v;
end $fn$;
revoke all on function public.next_document_number(uuid, text) from public, anon, authenticated;

create table public.products_services (
  id uuid primary key default gen_random_uuid(),
  name text not null, description text, category text,
  kind text not null default 'service' check (kind in ('service','product','fee')),
  unit_cost_cents  integer not null default 0 check (unit_cost_cents >= 0),
  unit_price_cents integer not null default 0 check (unit_price_cents >= 0),
  taxable boolean not null default true,
  active  boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.requests (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  property_id uuid references public.properties(id) on delete set null,
  title text not null, details text,
  status public.request_status not null default 'new',
  priority public.job_priority not null default 'normal',
  source text,
  requested_on date not null default current_date,
  due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.quotes (
  id uuid primary key default gen_random_uuid(),
  quote_number integer,
  customer_id uuid not null references public.customers(id) on delete restrict,
  property_id uuid references public.properties(id) on delete set null,
  request_id  uuid references public.requests(id) on delete set null,
  title text,
  status public.quote_status not null default 'draft',
  subtotal_cents integer not null default 0,
  tax_cents      integer not null default 0,
  total_cents    integer not null default 0,
  deposit_required_cents integer not null default 0 check (deposit_required_cents >= 0),
  deposit_paid_cents     integer not null default 0 check (deposit_paid_cents >= 0),
  valid_until date, sent_at timestamptz, approved_at timestamptz, notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.quote_line_items (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references public.quotes(id) on delete cascade,
  product_id uuid references public.products_services(id) on delete set null,
  description text not null,
  quantity numeric not null default 1 check (quantity > 0),
  unit_price_cents integer not null default 0,
  taxable boolean not null default true,
  sort_order integer not null default 0
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  job_number integer,
  customer_id uuid not null references public.customers(id) on delete restrict,
  property_id uuid references public.properties(id) on delete set null,
  quote_id   uuid references public.quotes(id) on delete set null,
  request_id uuid references public.requests(id) on delete set null,
  title text not null, description text,
  status public.job_status not null default 'unscheduled',
  priority public.job_priority not null default 'normal',
  scheduled_for date, completed_at timestamptz,
  estimated_cost_cents integer not null default 0,
  actual_cost_cents    integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.job_team_members (
  id uuid primary key default gen_random_uuid(),
  job_id   uuid not null references public.jobs(id) on delete cascade,
  agent_id uuid not null references public.profiles(id) on delete cascade,
  unique (job_id, agent_id)
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number integer,
  customer_id uuid not null references public.customers(id) on delete restrict,
  service_agreement_id uuid references public.service_agreements(id) on delete set null,
  job_id uuid references public.jobs(id) on delete set null,
  status public.invoice_status not null default 'draft',
  issue_date date not null default current_date,
  due_date date,
  subtotal_cents integer not null default 0,
  tax_cents      integer not null default 0,
  total_cents    integer not null default 0,
  amount_paid_cents integer not null default 0 check (amount_paid_cents >= 0),
  -- Void = the invoice was a mistake; the record stays, immutable, and any
  -- deposit is released. Bad debt = the work was real but will not be paid.
  -- Accountants need these to be different things.
  void_reason text, voided_at timestamptz, written_off_at timestamptz,
  stripe_invoice_id text, stripe_payment_intent_id text,
  sent_at timestamptz, notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint invoice_totals_sane check (total_cents >= 0 and subtotal_cents >= 0)
);

create table public.invoice_line_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  product_id uuid references public.products_services(id) on delete set null,
  dosage_id  uuid references public.dosages(id) on delete set null,
  description text not null,
  quantity numeric not null default 1 check (quantity > 0),
  unit_price_cents integer not null default 0,
  taxable boolean not null default true,
  sort_order integer not null default 0
);

-- One invoice can cover several properties (an HOA with six pools).
create table public.invoice_properties (
  id uuid primary key default gen_random_uuid(),
  invoice_id  uuid not null references public.invoices(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete restrict,
  unique (invoice_id, property_id)
);

-- A LOCAL ledger. Today Stripe IS the ledger and the app reads charges live
-- from the API; that does not survive multi-tenancy or reporting.
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id  uuid references public.invoices(id) on delete set null,
  customer_id uuid not null references public.customers(id) on delete restrict,
  amount_cents   integer not null check (amount_cents > 0),
  fee_cents      integer not null default 0,
  net_cents      integer not null default 0,
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  method public.payment_method not null default 'card',
  status public.payment_status not null default 'pending',
  stripe_charge_id text, stripe_payment_intent_id text, stripe_event_id text,
  received_at timestamptz not null default now(),
  notes text,
  created_at timestamptz not null default now()
);

create table public.customer_payment_methods (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  stripe_payment_method_id text not null,
  brand text, last4 text, exp_month smallint, exp_year smallint,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.customer_subscriptions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  service_agreement_id uuid references public.service_agreements(id) on delete set null,
  stripe_subscription_id text,
  status public.sub_status not null default 'active',
  amount_cents integer not null default 0,
  interval text not null default 'month',
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null, active boolean not null default true
);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references public.expense_categories(id) on delete set null,
  agent_id    uuid references public.profiles(id) on delete set null,
  job_id      uuid references public.jobs(id) on delete set null,
  property_id uuid references public.properties(id) on delete set null,
  vendor text, description text,
  amount_cents integer not null check (amount_cents >= 0),
  expense_date date not null default current_date,
  receipt_path text,
  created_at timestamptz not null default now()
);

select public.tenantize('products_services',        true);
select public.tenantize('requests');
select public.tenantize('quotes',                   true);
select public.tenantize('quote_line_items',         true);
select public.tenantize('jobs',                     true);
select public.tenantize('job_team_members');
select public.tenantize('invoices',                 true);
select public.tenantize('invoice_line_items',       true);
select public.tenantize('invoice_properties');
select public.tenantize('payments',                 true);
select public.tenantize('customer_payment_methods', true);
select public.tenantize('customer_subscriptions',   true);
select public.tenantize('expense_categories');
select public.tenantize('expenses',                 true);

-- Per-tenant document numbers and Stripe idempotency.
create unique index invoices_company_number_uk on public.invoices (company_id, invoice_number);
create unique index quotes_company_number_uk   on public.quotes   (company_id, quote_number);
create unique index jobs_company_number_uk     on public.jobs     (company_id, job_number);
create unique index payments_stripe_charge_uk  on public.payments (company_id, stripe_charge_id) where stripe_charge_id is not null;
create unique index payments_stripe_event_uk   on public.payments (company_id, stripe_event_id)  where stripe_event_id is not null;
create unique index invoices_stripe_pi_uk      on public.invoices (company_id, stripe_payment_intent_id) where stripe_payment_intent_id is not null;

-- Composite FKs on the money path.
alter table public.invoices drop constraint invoices_customer_id_fkey;
alter table public.invoices add constraint invoices_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;
alter table public.invoice_line_items drop constraint invoice_line_items_invoice_id_fkey;
alter table public.invoice_line_items add constraint ili_invoice_same_tenant
  foreign key (company_id, invoice_id) references public.invoices(company_id, id) on delete cascade;
alter table public.invoice_properties drop constraint invoice_properties_invoice_id_fkey;
alter table public.invoice_properties add constraint ip_invoice_same_tenant
  foreign key (company_id, invoice_id) references public.invoices(company_id, id) on delete cascade;
alter table public.invoice_properties drop constraint invoice_properties_property_id_fkey;
alter table public.invoice_properties add constraint ip_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete restrict;
alter table public.payments drop constraint payments_customer_id_fkey;
alter table public.payments add constraint payments_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;
alter table public.payments drop constraint payments_invoice_id_fkey;
alter table public.payments add constraint payments_invoice_same_tenant
  foreign key (company_id, invoice_id) references public.invoices(company_id, id) on delete set null;
alter table public.customer_payment_methods drop constraint customer_payment_methods_customer_id_fkey;
alter table public.customer_payment_methods add constraint cpm_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete cascade;
alter table public.quotes drop constraint quotes_customer_id_fkey;
alter table public.quotes add constraint quotes_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;
alter table public.jobs drop constraint jobs_customer_id_fkey;
alter table public.jobs add constraint jobs_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;

-- A shared trigger body must not reference a NEW field that does not exist on
-- every table it is attached to: plpgsql resolves the field when the statement
-- runs, so a flat `tg_table_name='invoices' and new.invoice_number is null`
-- raises 42703 the moment the trigger fires on quotes. Hence the nesting.
create or replace function public.assign_document_number()
returns trigger language plpgsql security definer set search_path = '' as $fn$
begin
  if tg_table_name = 'invoices' then
    if new.invoice_number is null then
      new.invoice_number := public.next_document_number(new.company_id, 'invoice');
    end if;
  elsif tg_table_name = 'quotes' then
    if new.quote_number is null then
      new.quote_number := public.next_document_number(new.company_id, 'quote');
    end if;
  elsif tg_table_name = 'jobs' then
    if new.job_number is null then
      new.job_number := public.next_document_number(new.company_id, 'job');
    end if;
  end if;
  return new;
end $fn$;
revoke all on function public.assign_document_number() from public, anon, authenticated;

-- Name matters: triggers fire in alphabetical order, so this runs AFTER
-- set_company_id and can therefore rely on company_id being populated.
create trigger zz_assign_document_number before insert on public.invoices
  for each row execute function public.assign_document_number();
create trigger zz_assign_document_number before insert on public.quotes
  for each row execute function public.assign_document_number();
create trigger zz_assign_document_number before insert on public.jobs
  for each row execute function public.assign_document_number();

create index invoices_customer_status_idx on public.invoices (company_id, customer_id, status);
create index invoices_due_idx on public.invoices (company_id, due_date) where status in ('sent','partial');
create index payments_invoice_idx on public.payments (company_id, invoice_id);
create index quotes_customer_idx  on public.quotes (company_id, customer_id, status);
create index jobs_scheduled_idx   on public.jobs (company_id, scheduled_for) where status <> 'cancelled';

create trigger touch_updated_at before update on public.invoices for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.quotes   for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.jobs     for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.requests for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.customer_subscriptions for each row execute function public.touch_updated_at();
