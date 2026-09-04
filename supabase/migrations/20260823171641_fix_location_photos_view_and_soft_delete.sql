-- ============================================================================
-- location_photos compat view: restore the five columns the app reads and
-- writes, and fix the write path.
--
-- The Photos page 400s for every user (PostgREST 42703). Root cause: five
-- columns the app depends on do not exist on visit_photos --
--   deleted_at / deleted_by  (soft delete   -- src/lib/photo-trash.ts)
--   content_hash             (dedupe        -- src/lib/photo-hash.ts)
--   equipment_scanned_at     (              -- src/lib/equipment-scan.ts)
--   request_id               (              -- src/components/RequestPhotos.tsx)
-- The Aug-12 migrations that added them ran ALTER TABLE against the VIEW name,
-- which cannot work, and were never re-issued against the real table.
--
-- CORRECTIONS to the first draft of this migration (do not reintroduce):
--   * The INSERT trigger's column list and VALUES list were misaligned by one:
--     `visit_id` received the property id and `new.visit_id` was dropped
--     entirely, so every photo created through the view was mis-linked and
--     violated the FK to visits.
--   * It added a NEW `water_body_id` column. visit_photos already has
--     `body_of_water_id`; a second column would have split one fact across two
--     places. The view aliases the existing column instead.
--   * It missed equipment_scanned_at, so the equipment scanner stayed broken.
--   * It exposed `property_id AS location_id`. Superseded by
--     20260823160000: this view speaks property_id like every other one, per
--     the standing rule "every view exposes property_id, never location_id, so
--     the whole codebase speaks one vocabulary". water_bodies remains the
--     single documented exception.
--
-- EMBED CAVEAT: visit_photos has FKs to BOTH properties and bodies_of_water, so
-- a PostgREST embed through this view (e.g. select=*,properties(name)) can
-- return PGRST201 "could not embed, more than one relationship found". No call
-- site embeds through location_photos today -- all are flat selects. If you add
-- one, disambiguate with the FK name rather than dropping a column the app needs.
--
-- Idempotent: safe to re-run.
-- ============================================================================

-- 1. Real columns on the real table ---------------------------------------
ALTER TABLE public.visit_photos
  ADD COLUMN IF NOT EXISTS deleted_at           timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by           uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS content_hash         text,
  ADD COLUMN IF NOT EXISTS equipment_scanned_at timestamptz,
  ADD COLUMN IF NOT EXISTS request_id           uuid REFERENCES public.requests(id) ON DELETE SET NULL;

-- Live photos only: every gallery query filters `deleted_at is null`.
CREATE INDEX IF NOT EXISTS visit_photos_live_idx
  ON public.visit_photos (property_id, taken_at DESC)
  WHERE deleted_at IS NULL;

-- Equipment scanner sweeps un-scanned Equipment photos.
CREATE INDEX IF NOT EXISTS visit_photos_equipment_unscanned_idx
  ON public.visit_photos (property_id)
  WHERE equipment_scanned_at IS NULL AND deleted_at IS NULL;

-- Dedupe, scoped to the tenant so two companies can hold the same image.
CREATE UNIQUE INDEX IF NOT EXISTS visit_photos_content_hash_idx
  ON public.visit_photos (company_id, COALESCE(property_id, taken_by), content_hash)
  WHERE content_hash IS NOT NULL AND deleted_at IS NULL;

-- 2. Compat view -----------------------------------------------------------
-- DROP first: CREATE OR REPLACE VIEW cannot add a column anywhere but the end,
-- and the restored columns interleave. Verified no other view or matview
-- depends on location_photos, so this drops nothing else. The INSTEAD OF
-- triggers go with the view and are recreated below.
DROP VIEW IF EXISTS public.location_photos;

CREATE VIEW public.location_photos
WITH (security_invoker = on) AS
  SELECT id,
         company_id,
         property_id,
         body_of_water_id  AS water_body_id,
         visit_id,
         job_id,
         request_id,
         storage_path      AS photo_url,
         media_type,
         caption,
         phase             AS category,
         lat,
         lng,
         taken_at,
         taken_by          AS uploaded_by,
         compressed_at,
         created_at,
         derivatives_ready,
         content_hash,
         equipment_scanned_at,
         deleted_at,
         deleted_by
    FROM public.visit_photos;

-- 3. Write paths -----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.location_photos_ins()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
declare v uuid;
begin
  insert into public.visit_photos (
    id, property_id, body_of_water_id, visit_id, job_id, request_id,
    storage_path, media_type, caption, phase, lat, lng, taken_at, taken_by,
    compressed_at, derivatives_ready, content_hash, equipment_scanned_at,
    deleted_at, deleted_by
  ) values (
    coalesce(new.id, gen_random_uuid()),
    new.property_id,
    new.water_body_id,
    new.visit_id,
    new.job_id,
    new.request_id,
    new.photo_url,
    coalesce(new.media_type, 'photo'),
    new.caption,
    new.category,
    new.lat,
    new.lng,
    coalesce(new.taken_at, now()),
    new.uploaded_by,
    new.compressed_at,
    coalesce(new.derivatives_ready, false),
    new.content_hash,
    new.equipment_scanned_at,
    new.deleted_at,
    new.deleted_by
  )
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
    property_id          = new.property_id,
    body_of_water_id     = new.water_body_id,
    visit_id             = new.visit_id,
    job_id               = new.job_id,
    request_id           = new.request_id,
    storage_path         = coalesce(new.photo_url, visit_photos.storage_path),
    media_type           = coalesce(new.media_type, visit_photos.media_type),
    caption              = new.caption,
    phase                = new.category,
    lat                  = new.lat,
    lng                  = new.lng,
    taken_at             = coalesce(new.taken_at, visit_photos.taken_at),
    taken_by             = new.uploaded_by,
    compressed_at        = new.compressed_at,
    derivatives_ready    = coalesce(new.derivatives_ready, visit_photos.derivatives_ready),
    content_hash         = new.content_hash,
    equipment_scanned_at = new.equipment_scanned_at,
    deleted_at           = new.deleted_at,
    deleted_by           = new.deleted_by
  where id = old.id;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.location_photos_del()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
begin
  -- Hard delete through the view still works; the app's own delete path
  -- (src/lib/photo-trash.ts) stamps deleted_at instead and never calls this.
  delete from public.visit_photos where id = old.id;
  return old;
end $function$;

CREATE TRIGGER location_photos_ins INSTEAD OF INSERT ON public.location_photos
  FOR EACH ROW EXECUTE FUNCTION public.location_photos_ins();
CREATE TRIGGER location_photos_upd INSTEAD OF UPDATE ON public.location_photos
  FOR EACH ROW EXECUTE FUNCTION public.location_photos_upd();
CREATE TRIGGER location_photos_del INSTEAD OF DELETE ON public.location_photos
  FOR EACH ROW EXECUTE FUNCTION public.location_photos_del();

COMMENT ON VIEW public.location_photos IS
  'Compat view over visit_photos. Exposes the legacy vocabulary: location_id, water_body_id, photo_url, category, uploaded_by.';
