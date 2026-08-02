-- ============================================================================
-- baseline_10 — compatibility views, and the corrections baseline_08 needed
--
-- Seven tables were renamed and reshaped by the normalized rewrite. Rather than
-- rewrite ~70 screens against the new shapes at once, each legacy name is a
-- view over the table that replaced it, writable through INSTEAD OF triggers.
-- The normalized tables stay the only source of truth.
--
--   location_photos    -> visit_photos
--   invoice_locations  -> invoice_properties
--   invoice_payments   -> payments
--   integrations       -> tenant_integrations
--   user_roles         -> profiles.role
--   user_permissions   -> user_grants
--   chemical_readings  -> readings   (wide columns <-> EAV rows)
--
-- Every view is security_invoker, so the tenant policies on the base tables do
-- the filtering; the view carries no privileges of its own.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Corrections to baseline_08
-- ---------------------------------------------------------------------------

-- An agreement is meaningless without its property; it should cascade like the
-- route assignment already does. Without this, deleting a property fails.
alter table public.service_agreements
  drop constraint if exists agreement_property_same_tenant;
alter table public.service_agreements
  add constraint agreement_property_same_tenant
    foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete cascade;

-- The app calls this visit_frequency.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'route_assignments'
               and column_name = 'frequency') then
    alter table public.route_assignments rename column frequency to visit_frequency;
  end if;
end $$;

alter table public.customer_subscriptions add column if not exists property_id uuid;
alter table public.customer_subscriptions
  drop constraint if exists cs_property_same_tenant;
alter table public.customer_subscriptions
  add constraint cs_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete set null;

-- visit_photos gains the fields the flat photo model carried
alter table public.visit_photos
  add column if not exists job_id        uuid,
  add column if not exists media_type    text default 'photo',
  add column if not exists lat           double precision,
  add column if not exists lng           double precision,
  add column if not exists compressed_at timestamptz;

-- ---------------------------------------------------------------------------
-- 2. locations — final form
--    `body_of_water_id` is deliberately NOT exposed: visit_photos and equipment
--    carry both property_id and body_of_water_id, and exposing both here makes
--    the embed ambiguous to PostgREST (PGRST201).
-- ---------------------------------------------------------------------------
create or replace view public.locations with (security_invoker = on) as
select p.id, p.company_id, p.customer_id,
  coalesce(nullif(p.nickname, ''), p.line1)                as name,
  p.line1                                                  as address,
  p.city, p.state,
  p.postal_code                                            as zip,
  p.latitude                                               as lat,
  p.longitude                                              as lng,
  p.gate_code,
  p.access_notes                                           as notes,
  p.zone, p.pet_info, p.service_notes, p.preferred_time,
  p.send_visit_reports, p.has_screen_enclosure, p.heavy_debris_load,
  p.active, p.created_at, p.updated_at,
  w.pool_type, w.pool_size,
  w.surface_type                                           as pool_surface,
  w.chemical_preferences,
  exists (select 1 from public.bodies_of_water s
          where s.property_id = p.id and s.kind = 'spa' and s.active) as has_spa,
  ra.agent_id                                              as assigned_agent_id,
  coalesce(ra.day_of_week, 0)::int                         as day_of_week,
  coalesce(sa.frequency, ra.visit_frequency, 'weekly')::text as visit_frequency,
  round(sa.rate_cents / 100.0, 2)                          as service_cost,
  coalesce(sa.rate_type in ('per_month','per_month_plus_chems','chems_included'), false)
                                                           as monthly_service_client
from public.properties p
left join lateral (select bw.* from public.bodies_of_water bw where bw.property_id = p.id
                   order by (bw.kind <> 'pool'), bw.created_at, bw.id limit 1) w on true
left join lateral (select r.* from public.route_assignments r
                   where r.property_id = p.id and r.active
                   order by r.created_at, r.id limit 1) ra on true
left join lateral (select s.* from public.service_agreements s
                   where s.property_id = p.id and s.status = 'active'
                   order by s.created_at, s.id limit 1) sa on true;

create or replace function public.locations_compat_insert()
returns trigger language plpgsql as $fn$
declare v_prop uuid;
begin
  insert into public.properties (
    id, customer_id, nickname, line1, city, state, postal_code, latitude, longitude,
    gate_code, access_notes, zone, pet_info, service_notes, preferred_time,
    send_visit_reports, has_screen_enclosure, heavy_debris_load, active
  ) values (
    coalesce(new.id, gen_random_uuid()), new.customer_id, new.name,
    coalesce(nullif(new.address, ''), new.name, ''), new.city, new.state, new.zip,
    new.lat, new.lng, new.gate_code, new.notes, new.zone, new.pet_info,
    new.service_notes, new.preferred_time, coalesce(new.send_visit_reports, true),
    coalesce(new.has_screen_enclosure, false), coalesce(new.heavy_debris_load, false),
    coalesce(new.active, true)
  ) returning id into v_prop;

  -- baseline_07 already created exactly one body of water for the property
  update public.bodies_of_water set
    pool_type            = coalesce(new.pool_type, pool_type),
    pool_size            = coalesce(new.pool_size, pool_size),
    surface_type         = coalesce(new.pool_surface, surface_type),
    chemical_preferences = coalesce(new.chemical_preferences, chemical_preferences),
    gallons              = coalesce(
                             nullif(regexp_replace(coalesce(new.pool_size,''), '\D', '', 'g'), '')::int,
                             gallons)
  where property_id = v_prop;

  if coalesce(new.has_spa, false) then
    insert into public.bodies_of_water (property_id, name, kind, gallons, gallons_source)
    values (v_prop, 'Spa', 'spa', 500, 'estimated_manual');
  end if;

  if new.assigned_agent_id is not null or new.day_of_week is not null then
    insert into public.route_assignments (property_id, agent_id, day_of_week, visit_frequency, active)
    values (v_prop, new.assigned_agent_id, coalesce(new.day_of_week, 0)::smallint,
            coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, true);
  end if;

  if new.service_cost is not null then
    insert into public.service_agreements (customer_id, property_id, rate_cents, rate_type, frequency, status)
    values (new.customer_id, v_prop, round(new.service_cost * 100)::int,
            case when coalesce(new.monthly_service_client, false)
                 then 'per_month' else 'per_stop' end::public.rate_type,
            coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, 'active');
  end if;

  new.id := v_prop;
  return new;
end $fn$;

create or replace function public.locations_compat_update()
returns trigger language plpgsql as $fn$
declare v_water uuid; v_route uuid; v_agr uuid;
begin
  update public.properties set
    customer_id = new.customer_id, nickname = new.name,
    line1 = coalesce(nullif(new.address, ''), line1),
    city = new.city, state = new.state, postal_code = new.zip,
    latitude = new.lat, longitude = new.lng, gate_code = new.gate_code,
    access_notes = new.notes, zone = new.zone, pet_info = new.pet_info,
    service_notes = new.service_notes, preferred_time = new.preferred_time,
    send_visit_reports = coalesce(new.send_visit_reports, true),
    has_screen_enclosure = coalesce(new.has_screen_enclosure, false),
    heavy_debris_load = coalesce(new.heavy_debris_load, false),
    active = coalesce(new.active, true), updated_at = now()
  where id = old.id;

  select bw.id into v_water from public.bodies_of_water bw where bw.property_id = old.id
  order by (bw.kind <> 'pool'), bw.created_at, bw.id limit 1;
  if v_water is not null then
    update public.bodies_of_water set
      pool_type = new.pool_type, pool_size = new.pool_size,
      surface_type = new.pool_surface, chemical_preferences = new.chemical_preferences,
      gallons = coalesce(nullif(regexp_replace(coalesce(new.pool_size,''), '\D', '', 'g'), '')::int, gallons),
      updated_at = now()
    where id = v_water;
  end if;

  -- has_spa toggles a second body of water rather than a flag
  if coalesce(new.has_spa, false)
     and not exists (select 1 from public.bodies_of_water
                     where property_id = old.id and kind = 'spa' and active) then
    insert into public.bodies_of_water (property_id, name, kind, gallons, gallons_source)
    values (old.id, 'Spa', 'spa', 500, 'estimated_manual');
  elsif not coalesce(new.has_spa, false) then
    update public.bodies_of_water set active = false
    where property_id = old.id and kind = 'spa' and active;
  end if;

  select r.id into v_route from public.route_assignments r
  where r.property_id = old.id and r.active order by r.created_at, r.id limit 1;
  if v_route is not null then
    update public.route_assignments set
      agent_id = new.assigned_agent_id,
      day_of_week = coalesce(new.day_of_week, 0)::smallint,
      visit_frequency = coalesce(new.visit_frequency, 'weekly')::public.visit_frequency,
      updated_at = now()
    where id = v_route;
  elsif new.assigned_agent_id is not null or coalesce(new.day_of_week, 0) <> 0 then
    insert into public.route_assignments (property_id, agent_id, day_of_week, visit_frequency, active)
    values (old.id, new.assigned_agent_id, coalesce(new.day_of_week, 0)::smallint,
            coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, true);
  end if;

  if new.service_cost is not null then
    select s.id into v_agr from public.service_agreements s
    where s.property_id = old.id and s.status = 'active' order by s.created_at, s.id limit 1;
    if v_agr is not null then
      update public.service_agreements set
        rate_cents = round(new.service_cost * 100)::int,
        rate_type = case when coalesce(new.monthly_service_client, false)
                         then 'per_month' else 'per_stop' end::public.rate_type,
        frequency = coalesce(new.visit_frequency, 'weekly')::public.visit_frequency,
        updated_at = now()
      where id = v_agr;
    else
      insert into public.service_agreements (customer_id, property_id, rate_cents, rate_type, frequency, status)
      values (new.customer_id, old.id, round(new.service_cost * 100)::int,
              case when coalesce(new.monthly_service_client, false)
                   then 'per_month' else 'per_stop' end::public.rate_type,
              coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, 'active');
    end if;
  end if;
  return new;
end $fn$;

-- ---------------------------------------------------------------------------
-- 3. location_photos -> visit_photos
-- ---------------------------------------------------------------------------
create or replace view public.location_photos with (security_invoker = on) as
select id, company_id, property_id, visit_id, job_id,
       storage_path as photo_url, media_type, caption, phase as category,
       lat, lng, taken_at, taken_by as uploaded_by, compressed_at, created_at
from public.visit_photos;

create or replace function public.location_photos_ins() returns trigger language plpgsql as $fn$
declare v uuid;
begin
  insert into public.visit_photos (id, property_id, visit_id, job_id, storage_path, media_type,
                                   caption, phase, lat, lng, taken_at, taken_by, compressed_at)
  values (coalesce(new.id, gen_random_uuid()), new.property_id, new.visit_id, new.job_id,
          new.photo_url, coalesce(new.media_type,'photo'), new.caption, new.category,
          new.lat, new.lng, coalesce(new.taken_at, now()), new.uploaded_by, new.compressed_at)
  returning id into v;
  new.id := v; return new;
end $fn$;

create or replace function public.location_photos_upd() returns trigger language plpgsql as $fn$
begin
  update public.visit_photos set
    property_id = new.property_id, visit_id = new.visit_id, job_id = new.job_id,
    storage_path = new.photo_url, media_type = new.media_type, caption = new.caption,
    phase = new.category, lat = new.lat, lng = new.lng, taken_at = new.taken_at,
    taken_by = new.uploaded_by, compressed_at = new.compressed_at
  where id = old.id;
  return new;
end $fn$;

create or replace function public.location_photos_del() returns trigger language plpgsql as $fn$
begin delete from public.visit_photos where id = old.id; return old; end $fn$;

drop trigger if exists location_photos_ins on public.location_photos;
drop trigger if exists location_photos_upd on public.location_photos;
drop trigger if exists location_photos_del on public.location_photos;
create trigger location_photos_ins instead of insert on public.location_photos for each row execute function public.location_photos_ins();
create trigger location_photos_upd instead of update on public.location_photos for each row execute function public.location_photos_upd();
create trigger location_photos_del instead of delete on public.location_photos for each row execute function public.location_photos_del();

-- ---------------------------------------------------------------------------
-- 4. invoice_locations -> invoice_properties
-- ---------------------------------------------------------------------------
create or replace view public.invoice_locations with (security_invoker = on) as
select id, company_id, invoice_id, property_id, now() as created_at
from public.invoice_properties;

create or replace function public.invoice_locations_ins() returns trigger language plpgsql as $fn$
declare v uuid;
begin
  insert into public.invoice_properties (id, invoice_id, property_id)
  values (coalesce(new.id, gen_random_uuid()), new.invoice_id, new.property_id) returning id into v;
  new.id := v; return new;
end $fn$;
create or replace function public.invoice_locations_del() returns trigger language plpgsql as $fn$
begin delete from public.invoice_properties where id = old.id; return old; end $fn$;

drop trigger if exists invoice_locations_ins on public.invoice_locations;
drop trigger if exists invoice_locations_del on public.invoice_locations;
create trigger invoice_locations_ins instead of insert on public.invoice_locations for each row execute function public.invoice_locations_ins();
create trigger invoice_locations_del instead of delete on public.invoice_locations for each row execute function public.invoice_locations_del();

-- ---------------------------------------------------------------------------
-- 5. invoice_payments -> payments   (dollars in, cents stored)
-- ---------------------------------------------------------------------------
create or replace view public.invoice_payments with (security_invoker = on) as
select id, company_id, invoice_id, customer_id, amount_cents / 100.0 as amount,
       method, status, stripe_charge_id, stripe_payment_intent_id,
       received_at as paid_at, notes, created_at
from public.payments;

create or replace function public.invoice_payments_ins() returns trigger language plpgsql as $fn$
declare v uuid;
begin
  insert into public.payments (id, invoice_id, customer_id, amount_cents, method, status,
                               stripe_charge_id, stripe_payment_intent_id, received_at, notes)
  values (coalesce(new.id, gen_random_uuid()), new.invoice_id, new.customer_id,
          round(coalesce(new.amount, 0) * 100)::int,
          coalesce(new.method, 'other')::public.payment_method,
          coalesce(new.status, 'succeeded')::public.payment_status,
          new.stripe_charge_id, new.stripe_payment_intent_id,
          coalesce(new.paid_at, now()), new.notes)
  returning id into v;
  new.id := v; return new;
end $fn$;

drop trigger if exists invoice_payments_ins on public.invoice_payments;
create trigger invoice_payments_ins instead of insert on public.invoice_payments for each row execute function public.invoice_payments_ins();

-- ---------------------------------------------------------------------------
-- 6. integrations -> tenant_integrations (per-provider settings live in config)
-- ---------------------------------------------------------------------------
create or replace view public.integrations with (security_invoker = on) as
select id, company_id, provider, external_id,
       config ->> 'access_token'                    as access_token,
       config ->> 'refresh_token'                   as refresh_token,
       (config ->> 'token_expires_at')::timestamptz as token_expires_at,
       (config ->> 'user_id')::uuid                 as user_id,
       (config ->> 'property_id')::uuid             as property_id,
       coalesce((config ->> 'sync_contacts')::boolean, false)     as sync_contacts,
       coalesce((config ->> 'sync_appointments')::boolean, false) as sync_appointments,
       coalesce((config ->> 'sync_notes')::boolean, false)        as sync_notes,
       created_at                                   as connected_at,
       created_at,
       (config ->> 'last_synced_at')::timestamptz   as last_synced_at,
       created_at                                   as updated_at
from public.tenant_integrations;

-- ---------------------------------------------------------------------------
-- 7. user_roles -> profiles.role
-- ---------------------------------------------------------------------------
create or replace view public.user_roles with (security_invoker = on) as
select id, id as user_id, company_id,
       case role when 'owner' then 'admin' when 'dispatcher' then 'manager'
                 when 'office' then 'office' when 'tech' then 'agent'
                 when 'read_only' then 'reporter' end as role
from public.profiles;

create or replace function public.user_roles_write() returns trigger language plpgsql as $fn$
begin
  update public.profiles
     set role = case new.role when 'admin' then 'owner' when 'manager' then 'dispatcher'
                              when 'office' then 'office' when 'agent' then 'tech'
                              when 'reporter' then 'read_only' else 'tech' end::public.company_role
   where id = new.user_id;
  return new;
end $fn$;

-- deleting a "role row" must not delete the person: the app deletes then re-inserts
create or replace function public.user_roles_del() returns trigger language plpgsql as $fn$
begin return old; end $fn$;

drop trigger if exists user_roles_ins on public.user_roles;
drop trigger if exists user_roles_upd on public.user_roles;
drop trigger if exists user_roles_del on public.user_roles;
create trigger user_roles_ins instead of insert on public.user_roles for each row execute function public.user_roles_write();
create trigger user_roles_upd instead of update on public.user_roles for each row execute function public.user_roles_write();
create trigger user_roles_del instead of delete on public.user_roles for each row execute function public.user_roles_del();

-- ---------------------------------------------------------------------------
-- 8. user_permissions -> user_grants   (a grant is a row; `granted` is presence)
-- ---------------------------------------------------------------------------
create or replace view public.user_permissions with (security_invoker = on) as
select id, company_id, profile_id as user_id, grant_key::text as permission_key,
       true as granted, granted_by, granted_at as created_at, granted_at as updated_at
from public.user_grants;

create or replace function public.user_permissions_write() returns trigger language plpgsql as $fn$
declare k public.grant_key;
begin
  begin k := new.permission_key::public.grant_key;
  exception when others then return new;   -- unknown key: ignore, do not fail the request
  end;

  if coalesce(new.granted, true) then
    insert into public.user_grants (profile_id, grant_key, granted_by)
    values (new.user_id, k, new.granted_by) on conflict do nothing;
  else
    delete from public.user_grants where profile_id = new.user_id and grant_key = k;
  end if;
  return new;
end $fn$;

create or replace function public.user_permissions_del() returns trigger language plpgsql as $fn$
begin delete from public.user_grants where id = old.id; return old; end $fn$;

drop trigger if exists user_permissions_ins on public.user_permissions;
drop trigger if exists user_permissions_upd on public.user_permissions;
drop trigger if exists user_permissions_del on public.user_permissions;
create trigger user_permissions_ins instead of insert on public.user_permissions for each row execute function public.user_permissions_write();
create trigger user_permissions_upd instead of update on public.user_permissions for each row execute function public.user_permissions_write();
create trigger user_permissions_del instead of delete on public.user_permissions for each row execute function public.user_permissions_del();

-- ---------------------------------------------------------------------------
-- 9. chemical_readings -> readings   (wide columns <-> EAV rows)
-- ---------------------------------------------------------------------------
create or replace function public.reading_def(p_code text, p_kind public.reading_kind default 'numeric')
returns uuid language plpgsql as $fn$
declare v uuid;
begin
  select id into v from public.reading_definitions where code = p_code limit 1;
  if v is null then
    insert into public.reading_definitions (code, label, kind, active)
    values (p_code, initcap(replace(p_code, '_', ' ')), p_kind, true)
    returning id into v;
  end if;
  return v;
end $fn$;

create or replace view public.chemical_readings with (security_invoker = on) as
select
  (array_agg(r.id order by r.id))[1]                                    as id,
  r.company_id,
  v.property_id,
  r.visit_id,
  max(r.recorded_at)                                                    as reading_date,
  (array_agg(r.recorded_by) filter (where r.recorded_by is not null))[1] as recorded_by,
  max(r.value_text)    filter (where d.code = 'notes')             as notes,
  max(r.value_numeric) filter (where d.code = 'ph')                as ph,
  max(r.value_numeric) filter (where d.code = 'free_chlorine')     as free_chlorine,
  max(r.value_numeric) filter (where d.code = 'total_chlorine')    as total_chlorine,
  max(r.value_numeric) filter (where d.code = 'alkalinity')        as alkalinity,
  max(r.value_numeric) filter (where d.code = 'calcium_hardness')  as calcium_hardness,
  max(r.value_numeric) filter (where d.code = 'cya')               as cya,
  max(r.value_numeric) filter (where d.code = 'salt_level')        as salt_level,
  max(r.value_numeric) filter (where d.code = 'tds')               as tds,
  max(r.value_numeric) filter (where d.code = 'water_temperature') as water_temperature,
  min(r.recorded_at)                                               as created_at
from public.readings r
join public.reading_definitions d on d.id = r.definition_id
join public.visits v on v.id = r.visit_id
group by r.company_id, v.property_id, r.visit_id;

create or replace function public.chemical_readings_ins() returns trigger language plpgsql as $fn$
declare
  v_visit uuid := new.visit_id;
  v_prop  uuid := new.property_id;
  v_water uuid;
  v_when  timestamptz := coalesce(new.reading_date, now());
begin
  if v_prop is null and v_visit is not null then
    select property_id into v_prop from public.visits where id = v_visit;
  end if;
  if v_prop is null then
    raise exception 'chemical_readings needs property_id or visit_id' using errcode = '22004';
  end if;

  -- chemistry hangs off a visit; logging straight from the pool page makes a light one
  if v_visit is null then
    insert into public.visits (property_id, scheduled_date, status, visit_type, agent_id, completed_at)
    values (v_prop, v_when::date, 'completed', 'one_off', new.recorded_by, v_when)
    returning id into v_visit;
  end if;

  select id into v_water from public.bodies_of_water
  where property_id = v_prop order by (kind <> 'pool'), created_at, id limit 1;

  insert into public.readings (visit_id, body_of_water_id, definition_id, value_numeric, recorded_at, recorded_by)
  select v_visit, v_water, public.reading_def(x.code), x.val, v_when, new.recorded_by
  from (values
    ('ph', new.ph), ('free_chlorine', new.free_chlorine), ('total_chlorine', new.total_chlorine),
    ('alkalinity', new.alkalinity), ('calcium_hardness', new.calcium_hardness), ('cya', new.cya),
    ('salt_level', new.salt_level), ('tds', new.tds), ('water_temperature', new.water_temperature)
  ) as x(code, val)
  where x.val is not null;

  if coalesce(new.notes, '') <> '' then
    insert into public.readings (visit_id, body_of_water_id, definition_id, value_text, recorded_at, recorded_by)
    values (v_visit, v_water, public.reading_def('notes', 'text'), new.notes, v_when, new.recorded_by);
  end if;

  select id into new.id from public.readings where visit_id = v_visit order by id limit 1;
  new.visit_id := v_visit; new.property_id := v_prop;
  return new;
end $fn$;

drop trigger if exists chemical_readings_ins on public.chemical_readings;
create trigger chemical_readings_ins instead of insert on public.chemical_readings
  for each row execute function public.chemical_readings_ins();

grant select, insert, update, delete on
  public.locations, public.location_photos, public.invoice_locations,
  public.invoice_payments, public.integrations, public.user_roles,
  public.user_permissions, public.chemical_readings
to authenticated;

-- ---------------------------------------------------------------------------
-- 10. Foreign keys on the baseline_09 tables.
--     PostgREST resolves embedded resources from these; without them every
--     `select=*,customers(name)` against these tables fails with PGRST200.
-- ---------------------------------------------------------------------------
alter table public.customer_report_sends
  add constraint crs_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete cascade,
  add constraint crs_visit_same_tenant foreign key (company_id, visit_id)
    references public.visits (company_id, id) on delete cascade,
  add constraint crs_customer_same_tenant foreign key (company_id, customer_id)
    references public.customers (company_id, id) on delete cascade;

alter table public.recurring_invoice_configs
  add constraint ric_customer_same_tenant foreign key (company_id, customer_id)
    references public.customers (company_id, id) on delete cascade,
  add constraint ric_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete cascade;

alter table public.guide_media
  add constraint gm_guide_same_tenant foreign key (company_id, guide_id)
    references public.pool_guides (company_id, id) on delete cascade,
  add constraint gm_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete cascade;

alter table public.task_attachments
  add constraint ta_task_same_tenant foreign key (company_id, task_id)
    references public.tasks (company_id, id) on delete cascade;

alter table public.visit_qa_results
  add constraint vqr_visit_same_tenant foreign key (company_id, visit_id)
    references public.visits (company_id, id) on delete cascade,
  add constraint vqr_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete cascade;

alter table public.photo_comments
  add constraint pc_photo_same_tenant foreign key (company_id, photo_id)
    references public.visit_photos (company_id, id) on delete cascade;

alter table public.recommended_upgrades
  add constraint ru_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete cascade;

alter table public.ai_messages
  add constraint aim_conversation_same_tenant foreign key (company_id, conversation_id)
    references public.ai_conversations (company_id, id) on delete cascade;

alter table public.push_tokens
  add constraint pt_profile_fkey foreign key (user_id) references public.profiles (id) on delete cascade;
alter table public.notification_preferences
  add constraint np_profile_fkey foreign key (user_id) references public.profiles (id) on delete cascade;
alter table public.lead_seen_at
  add constraint lsa_profile_fkey foreign key (user_id) references public.profiles (id) on delete cascade;
alter table public.notification_tracking_prefs
  add constraint ntp_observer_fkey foreign key (observer_id) references public.profiles (id) on delete cascade,
  add constraint ntp_tracked_fkey  foreign key (tracked_user_id) references public.profiles (id) on delete cascade;
alter table public.ai_conversations
  add constraint aic_profile_fkey foreign key (user_id) references public.profiles (id) on delete cascade;
