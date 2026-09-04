-- Enable scheduling. pgmq was already installed, so transactional email was
-- being ENQUEUED correctly and then never drained: nothing on the platform ran
-- process-email-queue. The same gap silenced generate-recurring-invoices,
-- materialize-visits, auto-send-visit-reports and process-automations -- every
-- background job this product depends on.
--
-- Installing the extensions only creates the capability; no job is scheduled
-- here. The schedules need a service-role credential to call the functions,
-- which belongs in Vault (or the dashboard's Cron UI), not in a migration.
-- See supabase/scripts/schedule-background-jobs.sql.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
