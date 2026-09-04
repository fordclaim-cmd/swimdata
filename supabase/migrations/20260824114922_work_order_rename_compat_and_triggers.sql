-- ── 1. location_photos INSTEAD OF triggers ─────────────────────────────────
--
-- plpgsql bodies are not parsed until they run, so the column rename above did
-- NOT error here -- these would simply have failed at the next photo or voice
-- memo upload. They write visit_photos.work_order_id now while the view keeps
-- EXPOSING request_id, which is the whole point of a compat view: every photo
-- caller (voice-memo.ts, VisitDetail, RequestPhotos) needs no change at all.
create or replace function public.location_photos_ins()
returns trigger language plpgsql set search_path to 'public' as $function$
declare v uuid;
begin
  insert into public.visit_photos (
    id, property_id, body_of_water_id, visit_id, job_id, work_order_id,
    storage_path, media_type, caption, phase, lat, lng, taken_at, taken_by,
    compressed_at, derivatives_ready, content_hash, equipment_scanned_at,
    deleted_at, deleted_by
  ) values (
    coalesce(new.id, gen_random_uuid()),
    new.property_id, new.water_body_id, new.visit_id, new.job_id, new.request_id,
    new.photo_url, coalesce(new.media_type, 'photo'), new.caption, new.category,
    new.lat, new.lng, coalesce(new.taken_at, now()), new.uploaded_by,
    new.compressed_at, coalesce(new.derivatives_ready, false), new.content_hash,
    new.equipment_scanned_at, new.deleted_at, new.deleted_by
  )
  returning id into v;
  new.id := v; return new;
end $function$;

create or replace function public.location_photos_upd()
returns trigger language plpgsql set search_path to 'public' as $function$
begin
  update public.visit_photos set
    property_id          = new.property_id,
    body_of_water_id     = new.water_body_id,
    visit_id             = new.visit_id,
    job_id               = new.job_id,
    work_order_id        = new.request_id,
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

-- ── 2. Transitional compat views ───────────────────────────────────────────
--
-- The live Vercel site runs the PREVIOUS frontend build until the next push, so
-- a bare rename would break production the moment it applied. These keep the old
-- names answering until the new build is deployed, then get dropped.
--
-- Both select from a single table with no aggregation, so Postgres makes them
-- automatically updatable -- inserts and updates pass straight through without
-- INSTEAD OF triggers, column aliasing included.
--
-- security_invoker = on so the underlying RLS still applies; without it these
-- views would run as owner and bypass the tenant fence entirely.
create view public.requests with (security_invoker = on) as
  select * from public.work_orders;

create view public.request_comments with (security_invoker = on) as
  select id, company_id, work_order_id as request_id, user_id, body, created_at
  from public.work_order_comments;

grant select, insert, update, delete on public.requests          to authenticated;
grant select, insert, update, delete on public.request_comments  to authenticated;

comment on view public.requests is
  'TRANSITIONAL compat view over work_orders. Drop once the frontend using the old name is fully deployed.';
comment on view public.request_comments is
  'TRANSITIONAL compat view over work_order_comments. Drop with public.requests.';;
