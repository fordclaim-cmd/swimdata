ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS accept_card boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accept_ach boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accept_partial boolean NOT NULL DEFAULT false;