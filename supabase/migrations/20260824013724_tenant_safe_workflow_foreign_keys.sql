-- Make the request -> quote -> job -> invoice chain tenant-safe at the schema level.
--
-- The CUSTOMER links already used composite keys --
-- FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) --
-- which makes attaching another tenant's customer structurally impossible.
-- The WORKFLOW links did not: every one was a bare single-column reference, so
-- nothing but application code stopped one company's invoice pointing at
-- another company's job, or a quote pointing at another company's property --
-- which would render a stranger's service address straight into the quote UI.
--
-- RLS does not help here. It filters what a session can SELECT; it does not
-- constrain what a row may reference, and every one of these tables is written
-- by service-role edge functions where RLS does not apply at all.
--
-- Verified zero existing violations before adding these, and all four target
-- tables already carry the (company_id, id) unique index these require.
-- ON DELETE behaviour is preserved exactly as it was.

alter table public.quotes drop constraint if exists quotes_request_id_fkey;
alter table public.quotes add constraint quotes_request_same_tenant
  foreign key (company_id, request_id) references public.requests(company_id, id)
  on delete set null;

alter table public.quotes drop constraint if exists quotes_property_id_fkey;
alter table public.quotes add constraint quotes_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id)
  on delete set null;

alter table public.jobs drop constraint if exists jobs_quote_id_fkey;
alter table public.jobs add constraint jobs_quote_same_tenant
  foreign key (company_id, quote_id) references public.quotes(company_id, id)
  on delete set null;

alter table public.jobs drop constraint if exists jobs_request_id_fkey;
alter table public.jobs add constraint jobs_request_same_tenant
  foreign key (company_id, request_id) references public.requests(company_id, id)
  on delete set null;

alter table public.jobs drop constraint if exists jobs_property_id_fkey;
alter table public.jobs add constraint jobs_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id)
  on delete set null;

alter table public.invoices drop constraint if exists invoices_job_id_fkey;
alter table public.invoices add constraint invoices_job_same_tenant
  foreign key (company_id, job_id) references public.jobs(company_id, id)
  on delete set null;

alter table public.tasks drop constraint if exists tasks_property_id_fkey;
alter table public.tasks add constraint tasks_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id)
  on delete set null;;
