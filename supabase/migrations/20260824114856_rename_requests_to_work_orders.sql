-- Rename `requests` to `work_orders` to match the product's own vocabulary.
--
-- The UI has said "work order" 121 times across 29 files since the beginning
-- while the database said "requests". Not cosmetic in practice: it makes every
-- search ambiguous and has already caused two concrete misreadings of this
-- codebase -- once concluding a conversion flow did not exist because the grep
-- used the database's word instead of the code's.
--
-- Renamed wholesale. Leaving `request_id` columns pointing at a `work_orders`
-- table would be worse than either name used consistently.

alter table public.requests          rename to work_orders;
alter table public.request_comments  rename to work_order_comments;
alter type  public.request_status    rename to work_order_status;

alter table public.jobs                 rename column request_id to work_order_id;
alter table public.quotes               rename column request_id to work_order_id;
alter table public.visit_photos         rename column request_id to work_order_id;
alter table public.work_order_comments  rename column request_id to work_order_id;

-- work_orders.request_type was the same half-rename this change set exists to
-- avoid. requested_date is deliberately NOT renamed -- it means "the date the
-- customer asked for service", a natural phrase rather than an entity name.
alter table public.work_orders rename column request_type to work_order_type;

comment on column public.work_orders.work_order_type is
  'Category of work requested, e.g. repair, green-to-clean, equipment install.';

-- Constraints and indexes follow the table automatically but keep their names.
alter table public.work_orders rename constraint requests_pkey             to work_orders_pkey;
alter table public.work_orders rename constraint requests_company_id_fkey  to work_orders_company_id_fkey;
alter table public.work_orders rename constraint requests_customer_id_fkey to work_orders_customer_id_fkey;
alter table public.work_orders rename constraint requests_property_id_fkey to work_orders_property_id_fkey;
alter table public.work_orders rename constraint requests_tenant_uk        to work_orders_tenant_uk;
alter table public.work_orders rename constraint requests_triaged_by_fkey  to work_orders_triaged_by_fkey;

alter table public.work_order_comments rename constraint request_comments_pkey            to work_order_comments_pkey;
alter table public.work_order_comments rename constraint request_comments_body_check      to work_order_comments_body_check;
alter table public.work_order_comments rename constraint request_comments_company_id_fkey to work_order_comments_company_id_fkey;
alter table public.work_order_comments rename constraint request_comments_request_id_fkey to work_order_comments_work_order_id_fkey;
alter table public.work_order_comments rename constraint request_comments_tenant_uk       to work_order_comments_tenant_uk;
alter table public.work_order_comments rename constraint request_comments_user_id_fkey    to work_order_comments_user_id_fkey;

alter table public.jobs         rename constraint jobs_request_same_tenant     to jobs_work_order_same_tenant;
alter table public.quotes       rename constraint quotes_request_same_tenant   to quotes_work_order_same_tenant;
alter table public.visit_photos rename constraint visit_photos_request_id_fkey to visit_photos_work_order_id_fkey;

alter index public.requests_company_id_idx         rename to work_orders_company_id_idx;
alter index public.requests_customer_id_idx        rename to work_orders_customer_id_idx;
alter index public.requests_property_id_idx        rename to work_orders_property_id_idx;
alter index public.requests_route_order_idx        rename to work_orders_route_order_idx;
alter index public.requests_untriaged_idx          rename to work_orders_untriaged_idx;
alter index public.request_comments_company_id_idx rename to work_order_comments_company_id_idx;
alter index public.request_comments_request_idx    rename to work_order_comments_work_order_idx;
alter index public.jobs_request_id_idx             rename to jobs_work_order_id_idx;
alter index public.quotes_request_id_idx           rename to quotes_work_order_id_idx;

-- ── location_photos INSTEAD OF triggers ────────────────────────────────────
--
-- plpgsql bodies are not parsed until they run, so the column rename above did
-- NOT error here -- these would have failed at the next photo or voice-memo
-- upload instead. They write visit_photos.work_order_id now while the view keeps
-- EXPOSING request_id, so every photo caller needs no change at all.
--
-- Also passes company_id through, which it never did: that was pre-existing and
-- meant any SERVICE-ROLE caller hit "company_id is required", because
-- auth_company_id() is null there and set_company_id() fails closed.
create or replace function public.location_photos_ins()
returns trigger language plpgsql set search_path to 'public' as $fn$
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
end $fn$;

create or replace function public.location_photos_upd()
returns trigger language plpgsql set search_path to 'public' as $fn$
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
end $fn$;

comment on view public.location_photos is
  'Legacy compat view over visit_photos. Presents the OLD column vocabulary on purpose (photo_url, category, water_body_id, uploaded_by, request_id). The underlying column is visit_photos.work_order_id. Retire together with the other compat views.';

-- ── Transitional compat views ──────────────────────────────────────────────
--
-- The live Vercel site runs the PREVIOUS frontend build until the next push, so
-- a bare rename would break production the moment it applied. These keep the old
-- names answering until the new build is deployed, then get dropped.
--
-- Both select from a single table with no aggregation, so Postgres makes them
-- automatically updatable -- writes pass straight through, column aliasing
-- included, with no INSTEAD OF triggers needed.
--
-- security_invoker = on so the underlying RLS still applies; without it these
-- would run as owner and bypass the tenant fence entirely.
create view public.requests with (security_invoker = on) as
  select * from public.work_orders;

create view public.request_comments with (security_invoker = on) as
  select id, company_id, work_order_id as request_id, user_id, body, created_at
  from public.work_order_comments;

grant select, insert, update, delete on public.requests         to authenticated;
grant select, insert, update, delete on public.request_comments to authenticated;

comment on view public.requests is
  'TRANSITIONAL compat view over work_orders. Drop once the frontend using the old name is fully deployed.';
comment on view public.request_comments is
  'TRANSITIONAL compat view over work_order_comments. Drop with public.requests.';

-- ── Trigger functions were reachable as REST RPCs ──────────────────────────
--
-- Every compat-layer trigger function (19 of them) had EXECUTE for both `anon`
-- and `authenticated`, exposing each at /rest/v1/rpc/<name>. Several are
-- SECURITY DEFINER. Postgres refuses to run a trigger function called directly,
-- so the practical risk is low -- but it is needless surface on privileged code.
--
-- The trigger system does NOT consult these grants, so this changes no
-- behaviour. Done as a set so the whole class is closed, not just the two
-- the linter happened to name.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type t on t.oid = p.prorettype
    where n.nspname = 'public' and t.typname = 'trigger'
  loop
    execute format('revoke all on function %s from anon, authenticated, public', f.sig);
  end loop;
end $$;
