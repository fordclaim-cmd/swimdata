-- ── 1. Tenant-safe workflow foreign keys ────────────────────────────────────
--
-- The CUSTOMER links already used composite keys --
-- FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) --
-- making it structurally impossible to attach another tenant's customer. The
-- WORKFLOW links did not: every one was a bare single-column reference, so
-- nothing but application code stopped one company's invoice pointing at
-- another company's job, or a quote pointing at another company's property,
-- which would render a stranger's service address into the quote UI.
--
-- RLS does not cover this. It filters what a session may SELECT; it does not
-- constrain what a row may REFERENCE, and these tables are written by
-- service-role edge functions where RLS does not apply at all.
--
-- Verified zero existing violations first; all four targets already carried the
-- (company_id, id) unique index these require. ON DELETE behaviour preserved.
alter table public.quotes drop constraint if exists quotes_request_id_fkey;
alter table public.quotes add constraint quotes_request_same_tenant
  foreign key (company_id, request_id) references public.requests(company_id, id) on delete set null;

alter table public.quotes drop constraint if exists quotes_property_id_fkey;
alter table public.quotes add constraint quotes_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete set null;

alter table public.jobs drop constraint if exists jobs_quote_id_fkey;
alter table public.jobs add constraint jobs_quote_same_tenant
  foreign key (company_id, quote_id) references public.quotes(company_id, id) on delete set null;

alter table public.jobs drop constraint if exists jobs_request_id_fkey;
alter table public.jobs add constraint jobs_request_same_tenant
  foreign key (company_id, request_id) references public.requests(company_id, id) on delete set null;

alter table public.jobs drop constraint if exists jobs_property_id_fkey;
alter table public.jobs add constraint jobs_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete set null;

alter table public.invoices drop constraint if exists invoices_job_id_fkey;
alter table public.invoices add constraint invoices_job_same_tenant
  foreign key (company_id, job_id) references public.jobs(company_id, id) on delete set null;

alter table public.tasks drop constraint if exists tasks_property_id_fkey;
alter table public.tasks add constraint tasks_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete set null;

-- ── 2. Quote outcomes that could not be recorded ────────────────────────────
--
-- quote_status has carried `viewed` and `declined` since the schema was written
-- and NOTHING ever set either. An unopened quote and an ignored quote looked
-- identical, so there was no follow-up signal; and a customer had no way to say
-- no, so the only outcomes were "approved" or silence -- which reads as "hasn't
-- looked yet", and the office keeps chasing work already declined.
--
-- sent_at / approved_at / converted_at already follow this <status>_at
-- convention; these two were simply never added.
alter table public.quotes
  add column if not exists viewed_at      timestamptz,
  add column if not exists declined_at    timestamptz,
  add column if not exists decline_reason text;

comment on column public.quotes.viewed_at is
  'First time the customer opened this quote in the client portal.';
comment on column public.quotes.declined_at is
  'When the customer declined. Set only from a non-terminal status.';
comment on column public.quotes.decline_reason is
  'Optional free text from the customer, capped at 500 chars by the portal.';

create index if not exists quotes_viewed_at_idx
  on public.quotes (company_id, viewed_at) where viewed_at is not null;
create index if not exists quotes_declined_at_idx
  on public.quotes (company_id, declined_at) where declined_at is not null;
