-- ============================================================================
-- Restore the automation feature's three tables.
--
-- process-automations (deployed, ACTIVE, on an hourly pg_cron trigger) reads
-- and writes automation_sequences, automation_steps and automation_enrollments.
-- None of the three were ever created on this project, so every run of that
-- function has been a no-op: the first query (`automation_sequences`) 404s,
-- `activeSequences` comes back null, and the function returns `{ok:true}`.
-- Silent success, zero work done.
--
-- The audit note in 20260822161000 wrote these off as "legacy Lovable schema,
-- descoped". That was wrong about the automation trio specifically -- unlike
-- the HR and partner tables it lumped them in with, the automation code is
-- still deployed and still scheduled.
--
-- The original DDL (20260331235517) predates tenancy entirely: no company_id,
-- and RLS of `has_role(auth.uid(),'admin')` + `USING (true)` for every
-- authenticated user. Rebuilt here on the current house pattern instead --
-- company_id NOT NULL defaulting to auth_company_id(), composite same-tenant
-- FKs, set_company_id, touch_updated_at, tenant_all + tenant_fence -- modelled
-- on customer_report_sends. automation_steps.image_url comes from the later
-- 20260401001433; process-automations reads it when building MMS payloads.
-- ============================================================================

create table public.automation_sequences (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default public.auth_company_id()
                  references public.companies(id) on delete cascade,
  name          text not null,
  trigger_type  text not null default 'invoice_overdue',
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint automation_sequences_tenant_uk unique (company_id, id)
);

create table public.automation_steps (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default public.auth_company_id()
                     references public.companies(id) on delete cascade,
  sequence_id      uuid not null,
  step_order       integer not null default 0,
  delay_days       integer not null default 0,
  delay_reference  text not null default 'due_date',
  channel          text not null default 'email',
  subject          text,
  body_template    text not null default '',
  image_url        text,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint automation_steps_tenant_uk unique (company_id, id),
  constraint automation_steps_sequence_same_tenant
    foreign key (company_id, sequence_id)
    references public.automation_sequences(company_id, id) on delete cascade
);

create table public.automation_enrollments (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null default public.auth_company_id()
                        references public.companies(id) on delete cascade,
  sequence_id         uuid not null,
  customer_id         uuid not null,
  invoice_id          uuid,
  current_step_order  integer not null default 0,
  status              text not null default 'active',
  enrolled_at         timestamptz not null default now(),
  last_step_sent_at   timestamptz,
  cancelled_at        timestamptz,
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint automation_enrollments_tenant_uk unique (company_id, id),
  constraint automation_enrollments_sequence_same_tenant
    foreign key (company_id, sequence_id)
    references public.automation_sequences(company_id, id) on delete cascade,
  constraint automation_enrollments_customer_same_tenant
    foreign key (company_id, customer_id)
    references public.customers(company_id, id) on delete cascade,
  constraint automation_enrollments_invoice_same_tenant
    foreign key (company_id, invoice_id)
    references public.invoices(company_id, id) on delete cascade
);

create index idx_automation_steps_sequence
  on public.automation_steps (sequence_id, step_order);
create index idx_automation_enrollments_status
  on public.automation_enrollments (status, sequence_id);
create index idx_automation_enrollments_invoice
  on public.automation_enrollments (invoice_id);
create index idx_automation_enrollments_customer
  on public.automation_enrollments (customer_id);

create trigger set_company_id before insert on public.automation_sequences
  for each row execute function public.set_company_id();
create trigger set_company_id before insert on public.automation_steps
  for each row execute function public.set_company_id();
create trigger set_company_id before insert on public.automation_enrollments
  for each row execute function public.set_company_id();

create trigger touch_updated_at before update on public.automation_sequences
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.automation_steps
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.automation_enrollments
  for each row execute function public.touch_updated_at();

alter table public.automation_sequences   enable row level security;
alter table public.automation_steps       enable row level security;
alter table public.automation_enrollments enable row level security;

create policy tenant_all on public.automation_sequences
  for all to authenticated
  using (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));
create policy tenant_all on public.automation_steps
  for all to authenticated
  using (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));
create policy tenant_all on public.automation_enrollments
  for all to authenticated
  using (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));

-- Enrollments and steps carry invoice amounts and customer contact copy, so
-- they get the same restrictive second layer the financial tables have.
create policy tenant_fence on public.automation_sequences
  as restrictive for all to authenticated
  using (company_id = (select public.auth_company_id()));
create policy tenant_fence on public.automation_steps
  as restrictive for all to authenticated
  using (company_id = (select public.auth_company_id()));
create policy tenant_fence on public.automation_enrollments
  as restrictive for all to authenticated
  using (company_id = (select public.auth_company_id()));

grant select, insert, update, delete on public.automation_sequences   to authenticated, service_role;
grant select, insert, update, delete on public.automation_steps       to authenticated, service_role;
grant select, insert, update, delete on public.automation_enrollments to authenticated, service_role;

comment on table public.automation_enrollments is
  'Per-tenant enrollment of a customer/invoice in an automation sequence. Driven by the process-automations edge function.';
