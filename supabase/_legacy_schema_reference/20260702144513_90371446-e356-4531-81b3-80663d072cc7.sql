
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS default_payment_option text NOT NULL DEFAULT 'both',
  ADD COLUMN IF NOT EXISTS accept_online_invoice_payments boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accept_online_quote_deposits boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allow_deposits boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS default_deposit_type text NOT NULL DEFAULT 'percent',
  ADD COLUMN IF NOT EXISTS default_deposit_value numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_notification_email text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS send_payment_receipts boolean NOT NULL DEFAULT true;

ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_default_payment_option_check
    CHECK (default_payment_option IN ('both','card','ach')) NOT VALID;

ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_default_deposit_type_check
    CHECK (default_deposit_type IN ('percent','flat')) NOT VALID;
