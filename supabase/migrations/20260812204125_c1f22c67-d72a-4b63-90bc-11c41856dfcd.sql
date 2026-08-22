ALTER TABLE public.location_photos ADD COLUMN IF NOT EXISTS content_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS location_photos_dedupe_idx
  ON public.location_photos (COALESCE(location_id, uploaded_by), content_hash)
  WHERE content_hash IS NOT NULL AND deleted_at IS NULL;