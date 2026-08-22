ALTER TABLE public.customer_report_settings
  ADD COLUMN IF NOT EXISTS auto_send_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_send_hour integer NOT NULL DEFAULT 18;