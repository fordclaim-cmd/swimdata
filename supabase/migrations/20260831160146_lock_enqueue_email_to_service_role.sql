-- BLOCKER 3 (pre-launch audit 2026-08-31): enqueue_email was an open mail relay.
--
-- public.enqueue_email(text, jsonb) is SECURITY DEFINER and had EXECUTE granted
-- to `authenticated`. It validated the QUEUE NAME against an allow-list but
-- passed the PAYLOAD through untouched, and the consumer (process-email-queue)
-- hands payload.to / .from / .subject / .html straight to Resend. So any
-- authenticated session could send arbitrary HTML to an arbitrary recipient
-- from the platform's verified sending domain. With the project's legacy anon
-- JWT still enabled, "any authenticated session" is a low bar. The blast radius
-- was the sending domain's reputation.
--
-- Two changes, in this order:
--
--   1. A ROLE GUARD IN THE BODY. Named roles are revoked below, but a future
--      GRANT (or a restore from an older migration -- 20260823182006 granted
--      this to `authenticated` explicitly) would silently reopen the relay. The
--      guard makes the grant insufficient on its own.
--
--      It reads the PostgREST JWT role claim. An empty/absent claim means there
--      is no PostgREST request context at all -- a direct psql session, cron, or
--      a trigger -- which already required a real database credential to reach,
--      so that path stays open. A request arriving as `authenticated` or `anon`
--      is refused even if it somehow holds EXECUTE.
--
--   2. REVOKE FROM anon AND authenticated BY NAME. `revoke ... from public` does
--      NOT remove Supabase's direct grants to those roles; this project has
--      produced six separate findings from exactly that mistake.
--
-- The legitimate callers are unaffected. All four run as service_role:
--   supabase/functions/auth-email-hook/index.ts        queue auth_emails
--   supabase/functions/send-transactional-email/index.ts  queue transactional_emails
--   supabase/functions/process-automations/index.ts    queue transactional_emails
--   supabase/functions/process-email-queue/index.ts    (drain side, not this fn)
-- No database trigger or other stored procedure calls it (pg_proc.prosrc search
-- returned nothing but the function itself).
--
-- The two BROWSER callers -- src/pages/CollectDeposit.tsx and
-- src/pages/CollectPayment.tsx -- are moved behind the new
-- `send-payment-receipt` edge function, which resolves the recipient from the
-- invoice's own customer row and renders the fixed 'payment-receipt' registry
-- template. Neither could work as written in any case: both passed
-- queue_name "email_queue", which this function has rejected since
-- 20260823174000, so every receipt send raised 'unknown queue' and the screens
-- reported success anyway.
--
-- NOT DONE, deliberately: constraining the payload to an allow-list of template
-- names. The payload carries PRE-RENDERED html by design -- send-transactional-
-- email renders a React Email template and enqueues the markup, and
-- auth-email-hook does the same for auth mail. A template-name allow-list here
-- would break both. Template control now lives one layer up, in
-- send-transactional-email's registry check, which is the only door the browser
-- can reach.
create or replace function public.enqueue_email(queue_name text, payload jsonb)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  );
  v_payload jsonb;
begin
  -- Defence in depth behind the revoked grants. '' = no PostgREST context.
  if v_jwt_role <> '' and v_jwt_role <> 'service_role' then
    raise exception 'enqueue_email may only be called by the service role'
      using errcode = '42501';
  end if;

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

-- CREATE OR REPLACE preserves the existing ACL, so the revokes must follow it.
revoke execute on function public.enqueue_email(text, jsonb) from public;
revoke execute on function public.enqueue_email(text, jsonb) from anon;
revoke execute on function public.enqueue_email(text, jsonb) from authenticated;
grant  execute on function public.enqueue_email(text, jsonb) to service_role;
