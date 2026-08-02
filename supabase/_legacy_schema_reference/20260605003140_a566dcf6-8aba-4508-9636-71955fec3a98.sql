ALTER TABLE public.location_photos
  ADD COLUMN IF NOT EXISTS compressed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_location_photos_compress_backfill
  ON public.location_photos (created_at)
  WHERE compressed_at IS NULL AND media_type = 'photo';