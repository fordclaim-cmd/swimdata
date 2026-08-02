ALTER TABLE public.quotes
  ADD COLUMN deposit_mode text DEFAULT 'none',
  ADD COLUMN deposit_type text DEFAULT 'percent',
  ADD COLUMN deposit_value numeric DEFAULT 0;