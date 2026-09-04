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
--
-- CORRECTED 2026-08-23. The original version did:
--     ALTER TABLE public.location_photos ADD COLUMN ...
-- but `location_photos` is a compat VIEW over `visit_photos` (baseline_10), and
-- you cannot ALTER TABLE a view. That is why this migration never applied, while
-- the frontend that reads `derivatives_ready` shipped anyway — every Photos query
-- returned 42703 "column does not exist" in production.
--
-- The column belongs on the real table; the view and its INSTEAD OF write
-- triggers are extended to carry it through.

-- 1. Real column on the real table.
ALTER TABLE public.visit_photos
  ADD COLUMN IF NOT EXISTS derivatives_ready boolean NOT NULL DEFAULT false;

-- Partial index: the backfill job only ever scans rows still missing a ladder.
CREATE INDEX IF NOT EXISTS visit_photos_derivatives_pending_idx
  ON public.visit_photos (derivatives_ready)
  WHERE derivatives_ready = false;

-- 2. Expose it through the compat view. New columns may only be appended by
--    CREATE OR REPLACE VIEW, so derivatives_ready goes last. security_invoker
--    must be restated or the view would fall back to definer rights and
--    silently bypass the tenant fence.
CREATE OR REPLACE VIEW public.location_photos
WITH (security_invoker = on) AS
  SELECT id,
         company_id,
         property_id,
         visit_id,
         job_id,
         storage_path AS photo_url,
         media_type,
         caption,
         phase AS category,
         lat,
         lng,
         taken_at,
         taken_by AS uploaded_by,
         compressed_at,
         created_at,
         derivatives_ready
    FROM public.visit_photos;

-- 3. Write paths. Both triggers gain derivatives_ready; both also gain the
--    `SET search_path` that the Supabase security advisor flags on the
--    compat-layer trigger functions.
CREATE OR REPLACE FUNCTION public.location_photos_ins()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
declare v uuid;
begin
  insert into public.visit_photos (id, property_id, visit_id, job_id, storage_path, media_type,
                                   caption, phase, lat, lng, taken_at, taken_by, compressed_at,
                                   derivatives_ready)
  values (coalesce(new.id, gen_random_uuid()), new.property_id, new.visit_id, new.job_id,
          new.photo_url, coalesce(new.media_type,'photo'), new.caption, new.category,
          new.lat, new.lng, coalesce(new.taken_at, now()), new.uploaded_by, new.compressed_at,
          coalesce(new.derivatives_ready, false))
  returning id into v;
  new.id := v; return new;
end $function$;

CREATE OR REPLACE FUNCTION public.location_photos_upd()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
begin
  update public.visit_photos set
    property_id = new.property_id, visit_id = new.visit_id, job_id = new.job_id,
    storage_path = new.photo_url, media_type = new.media_type, caption = new.caption,
    phase = new.category, lat = new.lat, lng = new.lng, taken_at = new.taken_at,
    taken_by = new.uploaded_by, compressed_at = new.compressed_at,
    derivatives_ready = coalesce(new.derivatives_ready, visit_photos.derivatives_ready)
  where id = old.id;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.location_photos_del()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
begin
  delete from public.visit_photos where id = old.id;
  return old;
end $function$;

COMMENT ON COLUMN public.visit_photos.derivatives_ready IS
  'True once the d320/d1200 derivative ladder exists in storage for this photo.';
