ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS has_spa boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS has_screen_enclosure boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS heavy_debris_load boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS zone text;