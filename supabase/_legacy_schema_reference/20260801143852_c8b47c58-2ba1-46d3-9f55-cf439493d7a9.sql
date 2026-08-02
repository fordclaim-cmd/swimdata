CREATE UNIQUE INDEX IF NOT EXISTS customers_email_unique_ci
  ON public.customers (lower(trim(email)))
  WHERE email IS NOT NULL AND trim(email) <> '';