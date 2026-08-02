ALTER TABLE public.location_photos
  ADD COLUMN IF NOT EXISTS media_type text NOT NULL DEFAULT 'photo'
  CHECK (media_type IN ('photo', 'video'));

CREATE INDEX IF NOT EXISTS idx_location_photos_media_type
  ON public.location_photos (media_type);