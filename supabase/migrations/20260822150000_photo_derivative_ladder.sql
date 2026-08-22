-- CompanyCam-style photo derivative ladder.
--
-- Each photo gets two pre-baked derivatives stored alongside the original:
--   d320/<id>.jpg  — grid thumbnail (q0.6)
--   d1200/<id>.jpg — web/lightbox view (q0.72)
-- The original 1600px object remains the archive copy and is never displayed.
--
-- derivatives_ready marks rows whose ladder exists, so the gallery can serve
-- the pre-baked objects directly (no on-the-fly transform) and fall back to
-- the transform path for legacy rows.

ALTER TABLE public.location_photos
  ADD COLUMN IF NOT EXISTS derivatives_ready boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS location_photos_derivatives_ready_idx
  ON public.location_photos (derivatives_ready)
  WHERE derivatives_ready = false;
