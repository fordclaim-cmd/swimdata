-- Six columns the app has always written but which never made it into this
-- project. Each is defined in a repo migration that was applied to the OLD
-- Supabase project; the Aug-2 rebuild carried a schema snapshot across and
-- these were dropped on the floor. Every write to them 400'd with 42703,
-- invisible because the call sites are cast `as any`.
--
-- What was broken:
--   archive_*        -> archiving a customer failed outright
--   service_requested-> lead creation failed (the form marks it required)
--   name_source      -> client creation and customer edit failed
--   ai_generated_at  -> AI report summaries never recorded a timestamp

alter table public.customers
  add column if not exists archive_reason    text,
  add column if not exists archive_notes     text,
  add column if not exists archived_at       timestamptz,
  add column if not exists archived_by       uuid,
  add column if not exists service_requested text,
  add column if not exists name_source       text not null default 'contact';

create index if not exists customers_archive_reason_idx
  on public.customers (archive_reason) where archive_reason is not null;

alter table public.customer_reports
  add column if not exists ai_generated_at timestamptz;

-- Backfill name_source to match the rule the original migration used.
update public.customers
   set name_source = 'company'
 where coalesce(customer_type, 'residential') = 'commercial'
   and nullif(trim(coalesce(business_name, '')), '') is not null
   and name_source <> 'company';

-- The display-name trigger derives `name` from the contact/company fields.
-- Function body is the hardened 20260812215859 revision (SET search_path).
create or replace function public.sync_customer_display_name()
returns trigger
language plpgsql
set search_path = public
as $function$
declare
  v_company text;
  v_contact text;
  v_derived text;
begin
  v_company := nullif(trim(coalesce(NEW.business_name, '')), '');
  v_contact := nullif(trim(regexp_replace(
    coalesce(NEW.first_name, '') || ' ' || coalesce(NEW.last_name, ''),
    '\s+', ' ', 'g'
  )), '');

  if coalesce(NEW.name_source, 'contact') = 'company' then
    v_derived := coalesce(v_company, v_contact);
  else
    v_derived := coalesce(v_contact, v_company);
  end if;

  if v_derived is not null then
    NEW.name := v_derived;
  end if;

  return NEW;
end;
$function$;

-- name_source is added to the trigger's column list deliberately. The original
-- list predates name_source; once the function body started reading it,
-- flipping only name_source stopped re-deriving `name` -- so switching a
-- customer between contact- and company-named silently did nothing.
drop trigger if exists trg_sync_customer_display_name on public.customers;
create trigger trg_sync_customer_display_name
before insert or update of first_name, last_name, business_name, customer_type, name, name_source
on public.customers
for each row
execute function public.sync_customer_display_name();;
