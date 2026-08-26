-- Replays supabase/migrations/20260804233651_ae955973-302c-4d13-879c-b40ef96517fc.sql,
-- which was committed but never applied to this project. auto-send-visit-reports
-- gates on auto_send_enabled; with the column missing the gate query errored,
-- the error was discarded, and the function read as "reports disabled" -- an
-- accident, not a safety property. Default false keeps every existing tenant
-- opted OUT, which is the behaviour observed today.
ALTER TABLE public.customer_report_settings
  ADD COLUMN IF NOT EXISTS auto_send_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_send_hour integer NOT NULL DEFAULT 18;
