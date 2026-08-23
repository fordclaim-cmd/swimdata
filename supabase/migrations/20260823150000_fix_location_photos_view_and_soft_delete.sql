-- ============================================================================
-- Fix the location_photos compat view + visit_photos missing columns.
--
-- Found 2026-08-23 by live E2E: the Photos page 400s for every user
-- (PostgREST 42703). Root causes, both on prod:
--
--   1. The baseline_10 compat view `location_photos` selects visit_photos
--      columns but never aliased `property_id AS location_id`. Every app
--      query/filter/write addresses the parent as `location_id`, so the
--      feed SELECT and the upload UPSERT both fail with 42703.
--
--   2. Five columns the app reads/writes never landed on visit_photos:
--      deleted_at, deleted_by (soft delete), content_hash (dedupe),
--      request_id, water_body_id. The Aug-12 migrations that add them ran
--      ALTER TABLE on the VIEW name, which cannot work; they were never
--      re-issued against the real table.
--
-- derivatives_ready is already live (corrected migration applied) and is
-- restated here only to keep the view column order stable.
--
-- Idempotent: safe to run repeatedly.
-- ============================================================================

-- 1. Real columns on the real table ---------------------------------------
ALTER TABLE public.visit_photos
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS content_hash text,
  ADD COLUMN IF NOT EXISTS request_id uuid REFERENCES public.requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS water_body_id uuid REFERENCES public.bodies_of_water(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_visit_photos_deleted_at
  ON public.visit_photos (deleted_at) WHERE deleted_at IS NULL;

-- Dedupe index (from 20260812204125, re-issued against the real table).
CREATE UNIQUE INDEX IF NOT EXISTS location_photos_dedupe_idx
  ON public.visit_photos (COALESCE(property_id, taken_by), content_hash)
  WHERE content_hash IS NOT NULL AND deleted_at IS NULL;

-- 2. Compat view: expose every column the app addresses --------------------
--    location_id (alias of property_id) is the critical fix. New columns may
--    only be appended, so the full list is restated in the original order
--    with the additions last. security_invoker must be restated.
CREATE OR REPLACE VIEW public.location_photos
WITH (security_invoker = on) AS
  SELECT id,
         company_id,
         property_id,
         property_id AS location_id,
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
         derivatives_ready,
         deleted_at,
         deleted_by,
         content_hash,
         request_id,
         water_body_id
    FROM public.visit_photos;

-- 3. Write paths: carry the new columns through ----------------------------
CREATE OR REPLACE FUNCTION public.location_photos_ins()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
declare v uuid;
begin
  insert into public.visit_photos (id, property_id, visit_id, job_id, storage_path, media_type,
                                   caption, phase, lat, lng, taken_at, taken_by, compressed_at,
                                   derivatives_ready, deleted_at, deleted_by, content_hash,
                                   request_id, water_body_id)
  values (coalesce(new.id, gen_random_uuid()), new.property_id, coalesce(new.location_id, new.property_id),
          new.job_id, new.photo_url, coalesce(new.media_type,'photo'), new.caption, new.category,
          new.lat, new.lng, coalesce(new.taken_at, now()), new.uploaded_by, new.compressed_at,
          coalesce(new.derivatives_ready, false), new.deleted_at, new.deleted_by, new.content_hash,
          new.request_id, new.water_body_id)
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
    property_id = coalesce(new.location_id, new.property_id),
    visit_id = new.visit_id, job_id = new.job_id,
    storage_path = new.photo_url, media_type = new.media_type, caption = new.caption,
    phase = new.category, lat = new.lat, lng = new.lng, taken_at = new.taken_at,
    taken_by = new.uploaded_by, compressed_at = new.compressed_at,
    derivatives_ready = coalesce(new.derivatives_ready, visit_photos.derivatives_ready),
    deleted_at = new.deleted_at,
    deleted_by = new.deleted_by,
    content_hash = new.content_hash,
    request_id = new.request_id,
    water_body_id = new.water_body_id
  where id = old.id;
  return new;
end $function$;

-- location_photos_del unchanged: hard delete through the view still works.

-- 4. Rotation fix (the original bug under test): the rotate feature rewrites
--    the ORIGINAL storage object only. d320/d1200 derivatives and the browser
--    thumb cache keep showing the old orientation forever. Mark the ladder
--    stale on rotation so the UI can regenerate it.
--    (Handled in app code — see rotate-image.ts — this migration only makes
--    derivatives_ready resettable, which it already is.)
