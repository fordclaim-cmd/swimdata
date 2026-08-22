ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS cc_surcharge_pct numeric NOT NULL DEFAULT 3;