ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS pool_size text,
  ADD COLUMN IF NOT EXISTS pool_type text,
  ADD COLUMN IF NOT EXISTS zone text,
  ADD COLUMN IF NOT EXISTS has_spa boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS has_screen_enclosure boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS heavy_debris_load boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS estimate_low numeric,
  ADD COLUMN IF NOT EXISTS estimate_high numeric;