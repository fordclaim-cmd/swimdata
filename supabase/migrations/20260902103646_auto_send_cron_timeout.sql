-- The hourly auto-send-visit-reports cron fires net.http_post with NO
-- timeout_milliseconds, so pg_net's 5-second default applies. The function
-- fans out per tenant and routinely runs longer than that, so every hour the
-- request is abandoned mid-run while cron.job_run_details reports
-- 'succeeded' -- the SQL statement that ENQUEUED the request did succeed.
-- Nothing captures the function's actual result: sent, failed, per-tenant
-- reasons. Two minutes is generous for the current tenant count and still
-- bounded; the durable fix is for the function to answer 202 and process in
-- batches, which is a code change tracked separately.
--
-- Re-runnable: alter_job by name-resolved id.

do $$
declare
  v_jobid bigint;
begin
  select jobid into v_jobid from cron.job where jobname = 'auto-send-visit-reports';
  if v_jobid is null then
    raise notice 'auto-send-visit-reports cron not present; nothing to alter';
    return;
  end if;
  perform cron.alter_job(
    job_id := v_jobid,
    command := $cmd$
      select net.http_post(
        url := 'https://nehptsmfefgekpbjflqg.supabase.co/functions/v1/auto-send-visit-reports',
        headers := jsonb_build_object(
          'Content-Type','application/json',
          'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
      );
    $cmd$
  );
end $$;
