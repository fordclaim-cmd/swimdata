CREATE UNIQUE INDEX IF NOT EXISTS customers_email_unique_ci 
  ON public.customers USING btree (lower(email::text) text_pattern_ops) 
  WHERE status <> 'archived';

CREATE UNIQUE INDEX IF NOT EXISTS customers_phone_unique_norm 
  ON public.customers USING btree (norm_phone(phone)) 
  WHERE status <> 'archived';