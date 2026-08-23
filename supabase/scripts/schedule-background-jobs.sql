-- ============================================================================
-- Schedule the background jobs.  RUN THIS ONCE, BY HAND, IN THE SQL EDITOR.
-- ============================================================================
--
-- Not a migration: it needs the service-role key, which must never be committed
-- to the repo. Store it in Vault first, then run the rest of this file.
--
-- STEP 1 -- store the key (Supabase Dashboard -> Project Settings -> API to copy
-- it). Run this line on its own, then delete it from your editor history:
--
--   select vault.create_secret('PASTE_SERVICE_ROLE_KEY_HERE', 'service_role_key');
--
-- STEP 2 -- run everything below. Re-running is safe: each job is unscheduled
-- first, so this doubles as the "change a schedule" script.
-- ============================================================================

do $$
declare
  v_key text;
  v_base text := 'https://nehptsmfefgekpbjflqg.supabase.co/functions/v1/';
  j record;
  -- name, cron schedule, function slug
  jobs text[][] := array[
    ['process-email-queue',       '* * * * *',    'process-email-queue'],
    ['materialize-visits',        '15 4 * * *',   'materialize-visits'],
    ['auto-send-visit-reports',   '0 * * * *',    'auto-send-visit-reports'],
    ['generate-recurring-invoices','30 5 * * *',  'generate-recurring-invoices'],
    ['process-automations',       '*/5 * * * *',  'process-automations']
  ];
begin
  select decrypted_secret into v_key
  from vault.decrypted_secrets where name = 'service_role_key';

  if v_key is null then
    raise exception 'Vault secret "service_role_key" not found. Do STEP 1 first.';
  end if;

  for j in select jobs[i][1] as name, jobs[i][2] as sched, jobs[i][3] as slug
           from generate_subscripts(jobs, 1) as i
  loop
    -- Unschedule first so this script is idempotent.
    perform cron.unschedule(j.name) where exists (
      select 1 from cron.job where jobname = j.name
    );

    perform cron.schedule(
      j.name,
      j.sched,
      format(
        $cmd$select net.http_post(
            url := %L,
            headers := jsonb_build_object(
              'Content-Type','application/json',
              'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')
            ),
            body := '{}'::jsonb
          );$cmd$,
        v_base || j.slug
      )
    );
  end loop;
end $$;

-- Verify:
--   select jobid, jobname, schedule, active from cron.job order by jobname;
-- Watch runs:
--   select jobname, status, return_message, start_time
--   from cron.job_run_details order by start_time desc limit 20;
