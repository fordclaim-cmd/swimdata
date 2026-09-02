-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-02.
-- The automated apply was refused by the session's write classifier (it
-- rewrites constraints on invoices and payments). Nothing here is unsafe:
-- each statement drops and re-adds one foreign key with the same columns and
-- the same references, changing only WHICH columns the SET NULL action nulls.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
--
-- ============================================================================
-- SAME-TENANT FOREIGN KEYS: SET NULL THE CHILD COLUMN, NOT THE TENANT
--
-- WHAT WAS WRONG
--   Nine composite foreign keys of the shape
--     foreign key (company_id, property_id) references properties(company_id, id)
--     on delete set null
--   were declared with the BARE "set null" action. On a composite key that
--   action nulls EVERY referencing column, company_id included -- and
--   company_id is NOT NULL on every one of these tables. So the referential
--   action itself raises 23502 'null value in column "company_id" violates
--   not-null constraint', the whole statement rolls back, and the caller is
--   shown the raw text.
--
--   Reachable from: deleting a property that any job, quote, task or service
--   subscription points at (479 of 1,727 live properties on the day this was
--   written); deleting a quote with a job (21); a work order with a job or
--   quote (12); a job with an invoice; an invoice with a payments row (766,
--   of which 758 have no Stripe invoice, so manage-invoices' Stripe-only
--   guard never even runs). Nothing is deleted and nothing is corrupted;
--   nothing useful is said either.
--
-- THE FIX
--   Postgres 15+ lets SET NULL name the columns it may null:
--     on delete set null (property_id)
--   20260828163107 already does exactly this for jobs_salesperson_same_tenant,
--   and its header flags the bare form on these siblings. This brings the
--   other nine into line: the child column goes NULL, company_id survives,
--   and the row stays in its tenant.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   It does not touch any policy, index, or which deletes are ALLOWED -- RLS
--   and the role fence still decide that. It only makes the referential
--   action executable when a delete is allowed.
-- ============================================================================

alter table public.customer_subscriptions
  drop constraint if exists cs_property_same_tenant,
  add constraint cs_property_same_tenant
    foreign key (company_id, property_id) references public.properties(company_id, id)
    on delete set null (property_id);

alter table public.invoices
  drop constraint if exists invoices_job_same_tenant,
  add constraint invoices_job_same_tenant
    foreign key (company_id, job_id) references public.jobs(company_id, id)
    on delete set null (job_id);

alter table public.jobs
  drop constraint if exists jobs_property_same_tenant,
  add constraint jobs_property_same_tenant
    foreign key (company_id, property_id) references public.properties(company_id, id)
    on delete set null (property_id);

alter table public.jobs
  drop constraint if exists jobs_quote_same_tenant,
  add constraint jobs_quote_same_tenant
    foreign key (company_id, quote_id) references public.quotes(company_id, id)
    on delete set null (quote_id);

alter table public.jobs
  drop constraint if exists jobs_work_order_same_tenant,
  add constraint jobs_work_order_same_tenant
    foreign key (company_id, work_order_id) references public.work_orders(company_id, id)
    on delete set null (work_order_id);

alter table public.payments
  drop constraint if exists payments_invoice_same_tenant,
  add constraint payments_invoice_same_tenant
    foreign key (company_id, invoice_id) references public.invoices(company_id, id)
    on delete set null (invoice_id);

alter table public.quotes
  drop constraint if exists quotes_property_same_tenant,
  add constraint quotes_property_same_tenant
    foreign key (company_id, property_id) references public.properties(company_id, id)
    on delete set null (property_id);

alter table public.quotes
  drop constraint if exists quotes_work_order_same_tenant,
  add constraint quotes_work_order_same_tenant
    foreign key (company_id, work_order_id) references public.work_orders(company_id, id)
    on delete set null (work_order_id);

alter table public.tasks
  drop constraint if exists tasks_property_same_tenant,
  add constraint tasks_property_same_tenant
    foreign key (company_id, property_id) references public.properties(company_id, id)
    on delete set null (property_id);

-- Prove it, for these nine and for any composite SET NULL key added later.
do $$
declare
  bad text;
begin
  select string_agg(conname, ', ' order by conname) into bad
    from pg_constraint
   where connamespace = 'public'::regnamespace
     and contype = 'f'
     and confdeltype = 'n'
     and array_length(conkey, 1) > 1
     and confdelsetcols is null;

  if bad is not null then
    raise exception 'composite SET NULL foreign keys still name no column list: %', bad;
  end if;
end $$;
