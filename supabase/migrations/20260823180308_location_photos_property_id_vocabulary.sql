-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823180308 as "location_photos_property_id_vocabulary".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Correction to 20260823150000.
--
-- That migration exposed property_id AS location_id on the location_photos
-- compat view, on the evidence that 16 call sites said location_id and none
-- said property_id. That evidence was a snapshot of a codebase mid-migration:
-- the schema-drift repair was concurrently converting those very call sites to
-- property_id, per the project's standing rule --
--
--   "Every view exposes property_id, never location_id, so the whole codebase
--    speaks one vocabulary."
--
-- so the two changes moved in opposite directions. The rule wins: this view
-- speaks property_id like every other one. water_bodies remains the single
-- documented exception that keeps location_id.
--
-- Everything else from 20260823150000 is retained: the five restored columns,
-- the body_of_water_id -> water_body_id alias, and the INSERT trigger whose
-- column/VALUES lists were misaligned by one.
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

CREATE TRIGGER location_photos_ins INSTEAD OF INSERT ON public.location_photos
  FOR EACH ROW EXECUTE FUNCTION public.location_photos_ins();
CREATE TRIGGER location_photos_upd INSTEAD OF UPDATE ON public.location_photos
  FOR EACH ROW EXECUTE FUNCTION public.location_photos_upd();
CREATE TRIGGER location_photos_del INSTEAD OF DELETE ON public.location_photos
  FOR EACH ROW EXECUTE FUNCTION public.location_photos_del();

COMMENT ON VIEW public.location_photos IS
  'Compat view over visit_photos. Speaks property_id like every other view; aliases water_body_id, photo_url, category, uploaded_by.';
