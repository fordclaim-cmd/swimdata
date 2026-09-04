-- email_send_log needs a tenant guard that permits platform-level mail.
--
-- The shared set_company_id() trigger raises when there is no tenant session
-- AND no company_id on the row. That is right for tenant DATA, and wrong here:
-- this log is written exclusively by process-email-queue under the SERVICE
-- ROLE, where auth_company_id() is always null. Every send therefore failed to
-- log -- silently, because the dispatcher did not check the insert error.
--
-- A tenant-less email is permanent and legitimate, not an edge case: a signup
-- confirmation is sent before the user has a company at all.
--
-- This variant keeps every protection that matters and relaxes only the one
-- that does not apply:
--   * session tenant present, row null      -> stamp it            (unchanged)
--   * session tenant present, row different -> REJECT              (unchanged)
--   * no session, row null                  -> allow: platform mail  (was: raise)
--   * no session, row set                   -> allow: service role attributing
--
-- Safe against the fence: the policy is `company_id = auth_company_id()`, and
-- `NULL = <uuid>` is NULL rather than true, so platform rows are invisible to
-- every tenant while the service role can still read them.
create or replace function public.set_company_id_email_log()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_company uuid := public.auth_company_id();
begin
  if v_company is not null then
    if new.company_id is null then
      new.company_id := v_company;
    elsif new.company_id <> v_company then
      raise exception
        'cross-tenant write rejected on %: session tenant is %, row specified %',
        tg_table_name, v_company, new.company_id
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  -- No session tenant: leave company_id as supplied, null included.
  return new;
end
$function$;

drop trigger if exists set_company_id on public.email_send_log;

create trigger set_company_id
  before insert or update on public.email_send_log
  for each row execute function public.set_company_id_email_log();;
