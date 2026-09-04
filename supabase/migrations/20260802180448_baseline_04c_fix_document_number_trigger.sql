-- A shared trigger body must not reference a NEW field that does not exist on
-- every table it is attached to: plpgsql resolves the field when the statement
-- runs, so `tg_table_name='invoices' and new.invoice_number is null` raises
-- 42703 the moment the trigger fires on quotes. Nest the field access inside
-- the branch that guarantees the column exists.
create or replace function public.assign_document_number()
returns trigger language plpgsql security definer set search_path = '' as $$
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
end $$;

revoke all on function public.assign_document_number() from public, anon, authenticated;
;
