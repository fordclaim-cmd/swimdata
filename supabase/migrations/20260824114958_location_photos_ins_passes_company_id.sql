-- location_photos_ins never passed company_id through to visit_photos.
--
-- Pre-existing, not a consequence of the work_orders rename. It worked in the
-- app because a signed-in session makes set_company_id() stamp the tenant
-- automatically -- but any SERVICE-ROLE caller (an edge function, a backfill,
-- an import) has always hit "company_id is required" instead, because
-- auth_company_id() is null there and the trigger fails closed.
--
-- Passing it explicitly makes the compat view usable from both contexts. The
-- tenant guard still rejects a mismatch, so this cannot be used to write a
-- photo into another company.
create or replace function public.location_photos_ins()
returns trigger language plpgsql set search_path to 'public' as $function$
declare v uuid;
begin
  insert into public.visit_photos (
    id, company_id, property_id, body_of_water_id, visit_id, job_id, work_order_id,
    storage_path, media_type, caption, phase, lat, lng, taken_at, taken_by,
    compressed_at, derivatives_ready, content_hash, equipment_scanned_at,
    deleted_at, deleted_by
  ) values (
    coalesce(new.id, gen_random_uuid()),
    new.company_id,
    new.property_id, new.water_body_id, new.visit_id, new.job_id, new.request_id,
    new.photo_url, coalesce(new.media_type, 'photo'), new.caption, new.category,
    new.lat, new.lng, coalesce(new.taken_at, now()), new.uploaded_by,
    new.compressed_at, coalesce(new.derivatives_ready, false), new.content_hash,
    new.equipment_scanned_at, new.deleted_at, new.deleted_by
  )
  returning id into v;
  new.id := v; return new;
end $function$;;
