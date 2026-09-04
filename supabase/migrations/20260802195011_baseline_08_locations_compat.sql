-- ============================================================================
-- baseline_08 — `locations` compatibility view
--
-- The app inherited a flat model where one row was simultaneously the address,
-- the pool, the route stop and the price. The new schema splits that into
-- properties / bodies_of_water / route_assignments / service_agreements, which
-- is what multi-property customers and pool+spa sites require.
--
-- This view puts the flat shape back on top of the normalized tables for the
-- single-body-of-water case, which is the overwhelming default and the one the
-- product deliberately optimizes for. Writes fan back out through INSTEAD OF
-- triggers, so the normalized tables remain the only source of truth.
--
-- security_invoker = on: the view carries no privileges of its own, so every
-- read and write is still filtered by the tenant policies on the base tables.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Fields the flat model carried that the normalized tables had not yet
--    modeled. These are real domain data with existing UI, not shims.
-- ---------------------------------------------------------------------------
alter table public.properties
  add column if not exists zone                 text,
  add column if not exists pet_info             text,
  add column if not exists service_notes        text,
  add column if not exists preferred_time       text,
  add column if not exists send_visit_reports   boolean not null default true,
  add column if not exists has_screen_enclosure boolean not null default false,
  add column if not exists heavy_debris_load    boolean not null default false;

alter table public.bodies_of_water
  add column if not exists pool_type            text,
  add column if not exists pool_size            text,
  add column if not exists chemical_preferences text;

-- ---------------------------------------------------------------------------
-- 2. The view
-- ---------------------------------------------------------------------------
create or replace view public.locations with (security_invoker = on) as
select
  p.id,
  p.company_id,
  p.customer_id,
  coalesce(nullif(p.nickname, ''), p.line1)                as name,
  p.line1                                                  as address,
  p.city,
  p.state,
  p.postal_code                                            as zip,
  p.latitude                                               as lat,
  p.longitude                                              as lng,
  p.gate_code,
  p.access_notes                                           as notes,
  p.zone,
  p.pet_info,
  p.service_notes,
  p.preferred_time,
  p.send_visit_reports,
  p.has_screen_enclosure,
  p.heavy_debris_load,
  p.active,
  p.created_at,
  p.updated_at,
  -- primary body of water: the pool if there is one, else whatever came first
  w.id                                                     as body_of_water_id,
  w.pool_type,
  w.pool_size,
  w.surface_type                                           as pool_surface,
  w.chemical_preferences,
  exists (
    select 1 from public.bodies_of_water s
    where s.property_id = p.id and s.kind = 'spa' and s.active
  )                                                        as has_spa,
  -- route
  ra.agent_id                                              as assigned_agent_id,
  coalesce(ra.day_of_week, 0)::int                         as day_of_week,
  coalesce(sa.frequency, ra.frequency, 'weekly')::text     as visit_frequency,
  -- money: cents are the truth, dollars are the legacy surface
  round(sa.rate_cents / 100.0, 2)                          as service_cost,
  coalesce(
    sa.rate_type in ('per_month', 'per_month_plus_chems', 'chems_included'),
    false
  )                                                        as monthly_service_client
from public.properties p
left join lateral (
  select bw.* from public.bodies_of_water bw
  where bw.property_id = p.id
  order by (bw.kind <> 'pool'), bw.created_at, bw.id
  limit 1
) w on true
left join lateral (
  select r.* from public.route_assignments r
  where r.property_id = p.id and r.active
  order by r.created_at, r.id
  limit 1
) ra on true
left join lateral (
  select s.* from public.service_agreements s
  where s.property_id = p.id and s.status = 'active'
  order by s.created_at, s.id
  limit 1
) sa on true;

comment on view public.locations is
  'Flat compatibility projection of properties + primary body of water + active route assignment + active service agreement. Writable via INSTEAD OF triggers.';

-- ---------------------------------------------------------------------------
-- 3. Writes fan back out to the normalized tables
-- ---------------------------------------------------------------------------
create or replace function public.locations_compat_insert()
returns trigger
language plpgsql
as $$
declare
  v_prop uuid;
begin
  insert into public.properties (
    id, customer_id, nickname, line1, city, state, postal_code,
    latitude, longitude, gate_code, access_notes, zone, pet_info,
    service_notes, preferred_time, send_visit_reports,
    has_screen_enclosure, heavy_debris_load, active
  ) values (
    coalesce(new.id, gen_random_uuid()), new.customer_id, new.name,
    coalesce(nullif(new.address, ''), new.name, ''), new.city, new.state, new.zip,
    new.lat, new.lng, new.gate_code, new.notes, new.zone, new.pet_info,
    new.service_notes, new.preferred_time, coalesce(new.send_visit_reports, true),
    coalesce(new.has_screen_enclosure, false), coalesce(new.heavy_debris_load, false),
    coalesce(new.active, true)
  )
  returning id into v_prop;

  -- baseline_07 already created exactly one body of water for the property
  update public.bodies_of_water set
    pool_type            = coalesce(new.pool_type, pool_type),
    pool_size            = coalesce(new.pool_size, pool_size),
    surface_type         = coalesce(new.pool_surface, surface_type),
    chemical_preferences = coalesce(new.chemical_preferences, chemical_preferences)
  where property_id = v_prop;

  if coalesce(new.has_spa, false) then
    insert into public.bodies_of_water (property_id, name, kind)
    values (v_prop, 'Spa', 'spa');
  end if;

  if new.assigned_agent_id is not null or new.day_of_week is not null then
    insert into public.route_assignments (property_id, agent_id, day_of_week, frequency, active)
    values (
      v_prop, new.assigned_agent_id, coalesce(new.day_of_week, 0)::smallint,
      coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, true
    );
  end if;

  if new.service_cost is not null then
    insert into public.service_agreements (
      customer_id, property_id, rate_cents, rate_type, frequency, status
    ) values (
      new.customer_id, v_prop, round(new.service_cost * 100)::int,
      case when coalesce(new.monthly_service_client, false)
           then 'per_month' else 'per_stop' end::public.rate_type,
      coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, 'active'
    );
  end if;

  new.id := v_prop;
  return new;
end;
$$;

create or replace function public.locations_compat_update()
returns trigger
language plpgsql
as $$
declare
  v_water uuid;
  v_route uuid;
  v_agr   uuid;
begin
  update public.properties set
    customer_id          = new.customer_id,
    nickname             = new.name,
    line1                = coalesce(nullif(new.address, ''), line1),
    city                 = new.city,
    state                = new.state,
    postal_code          = new.zip,
    latitude             = new.lat,
    longitude            = new.lng,
    gate_code            = new.gate_code,
    access_notes         = new.notes,
    zone                 = new.zone,
    pet_info             = new.pet_info,
    service_notes        = new.service_notes,
    preferred_time       = new.preferred_time,
    send_visit_reports   = coalesce(new.send_visit_reports, true),
    has_screen_enclosure = coalesce(new.has_screen_enclosure, false),
    heavy_debris_load    = coalesce(new.heavy_debris_load, false),
    active               = coalesce(new.active, true),
    updated_at           = now()
  where id = old.id;

  select bw.id into v_water from public.bodies_of_water bw
  where bw.property_id = old.id
  order by (bw.kind <> 'pool'), bw.created_at, bw.id limit 1;

  if v_water is not null then
    update public.bodies_of_water set
      pool_type            = new.pool_type,
      pool_size            = new.pool_size,
      surface_type         = new.pool_surface,
      chemical_preferences = new.chemical_preferences,
      updated_at           = now()
    where id = v_water;
  end if;

  -- has_spa toggles a secondary body of water rather than a flag
  if coalesce(new.has_spa, false)
     and not exists (select 1 from public.bodies_of_water
                     where property_id = old.id and kind = 'spa' and active) then
    insert into public.bodies_of_water (property_id, name, kind)
    values (old.id, 'Spa', 'spa');
  elsif not coalesce(new.has_spa, false) then
    update public.bodies_of_water set active = false
    where property_id = old.id and kind = 'spa' and active;
  end if;

  select r.id into v_route from public.route_assignments r
  where r.property_id = old.id and r.active
  order by r.created_at, r.id limit 1;

  if v_route is not null then
    update public.route_assignments set
      agent_id    = new.assigned_agent_id,
      day_of_week = coalesce(new.day_of_week, 0)::smallint,
      frequency   = coalesce(new.visit_frequency, 'weekly')::public.visit_frequency,
      updated_at  = now()
    where id = v_route;
  elsif new.assigned_agent_id is not null or coalesce(new.day_of_week, 0) <> 0 then
    insert into public.route_assignments (property_id, agent_id, day_of_week, frequency, active)
    values (old.id, new.assigned_agent_id, coalesce(new.day_of_week, 0)::smallint,
            coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, true);
  end if;

  if new.service_cost is not null then
    select s.id into v_agr from public.service_agreements s
    where s.property_id = old.id and s.status = 'active'
    order by s.created_at, s.id limit 1;

    if v_agr is not null then
      update public.service_agreements set
        rate_cents = round(new.service_cost * 100)::int,
        rate_type  = case when coalesce(new.monthly_service_client, false)
                          then 'per_month' else 'per_stop' end::public.rate_type,
        frequency  = coalesce(new.visit_frequency, 'weekly')::public.visit_frequency,
        updated_at = now()
      where id = v_agr;
    else
      insert into public.service_agreements (
        customer_id, property_id, rate_cents, rate_type, frequency, status
      ) values (
        new.customer_id, old.id, round(new.service_cost * 100)::int,
        case when coalesce(new.monthly_service_client, false)
             then 'per_month' else 'per_stop' end::public.rate_type,
        coalesce(new.visit_frequency, 'weekly')::public.visit_frequency, 'active'
      );
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.locations_compat_delete()
returns trigger
language plpgsql
as $$
begin
  delete from public.properties where id = old.id;
  return old;
end;
$$;

drop trigger if exists locations_compat_insert on public.locations;
drop trigger if exists locations_compat_update on public.locations;
drop trigger if exists locations_compat_delete on public.locations;

create trigger locations_compat_insert instead of insert on public.locations
  for each row execute function public.locations_compat_insert();
create trigger locations_compat_update instead of update on public.locations
  for each row execute function public.locations_compat_update();
create trigger locations_compat_delete instead of delete on public.locations
  for each row execute function public.locations_compat_delete();

grant select, insert, update, delete on public.locations to authenticated;
