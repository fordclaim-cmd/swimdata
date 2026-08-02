-- ============================================================================
-- Swimdata baseline 05 — SUPPORTING SUBSYSTEMS
--
-- The four config singletons from the single-tenant schema (company_settings
-- id=1, document_settings id=1, email_send_state CHECK(id=1), and the report
-- settings) become per-tenant rows keyed on company_id.
-- ============================================================================

create type public.comm_direction as enum ('inbound','outbound');
create type public.comm_channel   as enum ('sms','call','email');
create type public.task_status    as enum ('open','in_progress','done','cancelled');

create table public.company_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  company_name text, legal_name text, email citext, phone text, website text,
  address_line1 text, address_line2 text, city text, state text, postal_code text,
  logo_path text, brand_main_color text, brand_accent_color text,
  about_text text, policies_text text,
  social_google text, social_facebook text, social_instagram text,
  default_tax_rate numeric(6,4) not null default 0,
  cc_surcharge_pct numeric(5,2) not null default 0,
  sending_domain text,
  sending_domain_verified boolean not null default false,
  from_name text,
  updated_at timestamptz not null default now()
);
comment on column public.company_settings.sending_domain is
  'Per-tenant authenticated sending domain. Shared sending domains get spam-filtered, which silently kills service reports — a verified competitor weakness.';
comment on column public.company_settings.social_google is
  'The tenant OWN Google Business review link. Never hardcode one: every tenant review request would drive reviews to a single company.';

create table public.document_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  invoice_terms text, quote_terms text, invoice_footer text, payment_instructions text,
  updated_at timestamptz not null default now()
);

create table public.email_send_state (
  company_id uuid primary key references public.companies(id) on delete cascade,
  sent_this_hour integer not null default 0,
  hour_started_at timestamptz not null default now(),
  retry_after_until timestamptz,
  updated_at timestamptz not null default now()
);
comment on table public.email_send_state is
  'Per-tenant throttle. A global one meant one tenant hitting a provider rate limit stalled email delivery for every other tenant.';

create table public.visit_photos (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid references public.visits(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  body_of_water_id uuid references public.bodies_of_water(id) on delete set null,
  storage_path text not null, caption text,
  phase text check (phase in ('before','after','issue','equipment','other')),
  taken_at timestamptz not null default now(),
  taken_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
comment on column public.visit_photos.storage_path is
  'Always {company_id}/{entity}/{id}/... — the tenant prefix IS the storage fence.';

create table public.checklist_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null, applies_to text not null default 'visit',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.checklist_items (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.checklist_templates(id) on delete cascade,
  label text not null, required boolean not null default false,
  -- A spa and a pool need different checks, so an item may target a vessel kind.
  applies_to_kind public.body_kind,
  sort_order integer not null default 0
);

create table public.visit_checklist_results (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits(id) on delete cascade,
  item_id  uuid not null references public.checklist_items(id) on delete cascade,
  body_of_water_id uuid references public.bodies_of_water(id) on delete cascade,
  completed boolean not null default false, note text, completed_at timestamptz,
  unique (visit_id, item_id, body_of_water_id)
);

create table public.pool_guides (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  title text not null, body text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.comm_messages (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  channel public.comm_channel not null default 'sms',
  direction public.comm_direction not null,
  from_number text, to_number text, body text, external_id text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table public.comm_calls (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  direction public.comm_direction not null,
  from_number text, to_number text, duration_seconds integer,
  recording_path text, transcript text, external_id text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Webhooks arrive with NO session. This is how they are attributed to a tenant.
-- An event that cannot be matched here must be REJECTED — never resolved by
-- searching for the object id across all tenants.
create table public.tenant_integrations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  provider text not null, external_id text not null,
  config jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (provider, external_id)
);
alter table public.tenant_integrations enable row level security;
alter table public.tenant_integrations force row level security;
create policy tenant_all on public.tenant_integrations for select to authenticated
  using (company_id = (select public.auth_company_id()));

create table public.email_send_log (
  id uuid primary key default gen_random_uuid(),
  to_email citext not null, template text, subject text,
  status text not null default 'pending', provider_id text, error text,
  entity_type text, entity_id uuid, sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.suppressed_emails (
  id uuid primary key default gen_random_uuid(),
  email citext not null, reason text,
  created_at timestamptz not null default now()
);

create table public.email_unsubscribe_tokens (
  id uuid primary key default gen_random_uuid(),
  email citext not null, token text not null unique, used_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.client_portal_tokens (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  token text not null unique, expires_at timestamptz,
  last_used_at timestamptz, revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.visit_report_tokens (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits(id) on delete cascade,
  token text not null unique, expires_at timestamptz, viewed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null, details text,
  status public.task_status not null default 'open',
  priority public.job_priority not null default 'normal',
  assigned_to uuid references public.profiles(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  property_id uuid references public.properties(id) on delete set null,
  due_date date, completed_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.custom_field_definitions (
  id uuid primary key default gen_random_uuid(),
  entity text not null check (entity in ('customer','property','body_of_water','visit','job')),
  key text not null, label text not null,
  field_type text not null default 'text', options text[],
  sort_order integer not null default 0, active boolean not null default true
);

create table public.custom_field_values (
  id uuid primary key default gen_random_uuid(),
  definition_id uuid not null references public.custom_field_definitions(id) on delete cascade,
  entity_id uuid not null, value text,
  unique (definition_id, entity_id)
);

create table public.activity_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  entity_type text not null, entity_id uuid, action text not null,
  detail jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

select public.tenantize('company_settings');
select public.tenantize('document_settings');
select public.tenantize('email_send_state');
select public.tenantize('visit_photos');
select public.tenantize('checklist_templates');
select public.tenantize('checklist_items');
select public.tenantize('visit_checklist_results');
select public.tenantize('pool_guides');
select public.tenantize('comm_messages');
select public.tenantize('comm_calls');
select public.tenantize('email_send_log');
select public.tenantize('suppressed_emails');
select public.tenantize('email_unsubscribe_tokens');
select public.tenantize('client_portal_tokens', true);
select public.tenantize('visit_report_tokens');
select public.tenantize('tasks');
select public.tenantize('custom_field_definitions');
select public.tenantize('custom_field_values');
select public.tenantize('activity_log');

create unique index suppressed_emails_company_uk  on public.suppressed_emails (company_id, email);
create unique index custom_field_defs_company_uk  on public.custom_field_definitions (company_id, entity, key);
create index visit_photos_visit_idx    on public.visit_photos (company_id, visit_id);
create index visit_photos_property_idx on public.visit_photos (company_id, property_id, taken_at desc);
create index comm_messages_customer_idx on public.comm_messages (company_id, customer_id, occurred_at desc);
create index comm_calls_customer_idx    on public.comm_calls (company_id, customer_id, occurred_at desc);
create index tasks_assigned_idx  on public.tasks (company_id, assigned_to, status);
create index activity_entity_idx on public.activity_log (company_id, entity_type, entity_id, occurred_at desc);
create index email_log_status_idx on public.email_send_log (company_id, status, created_at desc);

create trigger touch_updated_at before update on public.company_settings for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.tasks            for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.pool_guides      for each row execute function public.touch_updated_at();
