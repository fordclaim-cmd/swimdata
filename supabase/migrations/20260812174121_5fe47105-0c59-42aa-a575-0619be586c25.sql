ALTER TABLE public.location_photos
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid;

CREATE INDEX IF NOT EXISTS idx_location_photos_deleted_at
  ON public.location_photos (deleted_at) WHERE deleted_at IS NULL;