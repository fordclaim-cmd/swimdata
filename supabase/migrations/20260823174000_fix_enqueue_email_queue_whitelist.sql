-- enqueue_email's whitelist named queues that nothing in this system uses.
--
-- It allowed only ('email_queue','email_dlq'), while every caller enqueues to
-- 'auth_emails' or 'transactional_emails' and process-email-queue polls those
-- same two names (with '<queue>_dlq' for dead letters). So EVERY enqueue the
-- application has ever attempted raised 'unknown queue' -- which is why no pgmq
-- queue was ever created and email_send_log is empty. Email has never worked.
--
-- The old names are dropped rather than kept for compatibility: a stale name
-- silently accepted is exactly how this diverged unnoticed in the first place.
create or replace function public.enqueue_email(queue_name text, payload jsonb)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_payload jsonb;
begin
  -- Must stay in step with the queues process-email-queue polls, and with the
  -- '<queue>_dlq' convention move_to_dlq builds from them.
  if queue_name not in (
    'auth_emails', 'transactional_emails',
    'auth_emails_dlq', 'transactional_emails_dlq'
  ) then
    raise exception 'unknown queue %', queue_name using errcode = '42501';
  end if;

  -- Server-stamped, never client-supplied.
  v_payload := coalesce(payload, '{}'::jsonb) || jsonb_build_object(
    'company_id', v_company,
    'enqueued_by', auth.uid(),
    'enqueued_at', now()
  );

  begin
    return pgmq.send(queue_name, v_payload);
  exception when undefined_table then
    -- First message on a queue creates it.
    perform pgmq.create(queue_name);
    return pgmq.send(queue_name, v_payload);
  end;
end;
$function$;

-- email_send_log.company_id was NOT NULL DEFAULT auth_company_id().
--
-- process-email-queue writes this log as the SERVICE ROLE, where
-- auth_company_id() is NULL, so every insert violated the NOT NULL constraint.
-- The dispatcher never checked that insert's error, so email sent successfully
-- and was NEVER logged -- no delivery history, and the duplicate-send guard
-- (which looks for an existing status='sent' row) could never match.
--
-- Nullable is correct on the merits: a signup confirmation is sent BEFORE the
-- user has a company. Safe against the fence -- the policy is
-- `company_id = auth_company_id()`, and `NULL = <uuid>` is NULL, not true, so
-- platform rows stay invisible to every tenant.
alter table public.email_send_log alter column company_id drop not null;

-- email_send_log needs a tenant guard that permits platform-level mail.
--
-- The shared set_company_id() trigger raises when there is no tenant session AND
-- no company_id on the row. Right for tenant DATA, wrong here: this log is
-- written exclusively by process-email-queue under the SERVICE ROLE, where
-- auth_company_id() is always null. Dropping NOT NULL was not enough -- the
-- trigger raised 22004 regardless.
--
-- Keeps every protection that matters, relaxes only the inapplicable one:
--   session present, row null      -> stamp it              (unchanged)
--   session present, row different -> REJECT                (unchanged)
--   no session, row null           -> allow: platform mail  (was: raise)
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
  return new;
end
$function$;

drop trigger if exists set_company_id on public.email_send_log;
create trigger set_company_id
  before insert or update on public.email_send_log
  for each row execute function public.set_company_id_email_log();
