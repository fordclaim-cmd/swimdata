-- Per-tenant document numbers, and the composite FKs on the money path.
create unique index invoices_company_number_uk on public.invoices (company_id, invoice_number);
create unique index quotes_company_number_uk   on public.quotes   (company_id, quote_number);
create unique index jobs_company_number_uk     on public.jobs     (company_id, job_number);

-- Stripe ids must be unique per tenant so a replayed webhook cannot double-post.
create unique index payments_stripe_charge_uk on public.payments (company_id, stripe_charge_id)
  where stripe_charge_id is not null;
create unique index payments_stripe_event_uk  on public.payments (company_id, stripe_event_id)
  where stripe_event_id is not null;
create unique index invoices_stripe_pi_uk on public.invoices (company_id, stripe_payment_intent_id)
  where stripe_payment_intent_id is not null;

-- Composite FKs: the money path is where a cross-tenant staple is catastrophic.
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

-- Auto-assign document numbers so no caller can forget.
create or replace function public.assign_document_number()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'invoices' and new.invoice_number is null then
    new.invoice_number := public.next_document_number(new.company_id, 'invoice');
  elsif tg_table_name = 'quotes' and new.quote_number is null then
    new.quote_number := public.next_document_number(new.company_id, 'quote');
  elsif tg_table_name = 'jobs' and new.job_number is null then
    new.job_number := public.next_document_number(new.company_id, 'job');
  end if;
  return new;
end $$;

revoke all on function public.assign_document_number() from public, anon, authenticated;

alter table public.invoices alter column invoice_number drop not null;
alter table public.quotes   alter column quote_number   drop not null;
alter table public.jobs     alter column job_number     drop not null;

-- Runs AFTER set_company_id (alphabetical order of trigger names matters here:
-- 'set_company_id' < 'zz_assign_document_number'), so company_id is populated.
create trigger zz_assign_document_number before insert on public.invoices
  for each row execute function public.assign_document_number();
create trigger zz_assign_document_number before insert on public.quotes
  for each row execute function public.assign_document_number();
create trigger zz_assign_document_number before insert on public.jobs
  for each row execute function public.assign_document_number();

create index invoices_customer_status_idx on public.invoices (company_id, customer_id, status);
create index invoices_due_idx on public.invoices (company_id, due_date)
  where status in ('sent','partial');
create index payments_invoice_idx on public.payments (company_id, invoice_id);
create index quotes_customer_idx on public.quotes (company_id, customer_id, status);
create index jobs_scheduled_idx on public.jobs (company_id, scheduled_for) where status <> 'cancelled';

create trigger touch_updated_at before update on public.invoices for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.quotes   for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.jobs     for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.requests for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.customer_subscriptions for each row execute function public.touch_updated_at();
;
