ALTER TABLE public.location_photos
  ADD COLUMN IF NOT EXISTS lat numeric,
  ADD COLUMN IF NOT EXISTS lng numeric,
  ADD COLUMN IF NOT EXISTS taken_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_location_photos_taken_at
  ON public.location_photos (taken_at DESC);