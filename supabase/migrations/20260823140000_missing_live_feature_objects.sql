-- ============================================================================
-- Restore database objects that live app features query but that the baseline
-- schema never created.
--
-- Found 2026-08-23 by regenerating src/integrations/supabase/types.ts from the
-- real database. The committed types file had been generated against the OLD
-- legacy schema, so TypeScript happily accepted queries against tables that do
-- not exist here — they only failed at runtime, as PostgREST 42P01/42703.
--
-- Two distinct problems, both fixed here:
--
--   1. water_bodies — a RENAME the compat layer missed. The table is
--      `bodies_of_water`; 11 call sites still say `water_bodies` and address
--      the parent as `location_id`. baseline_10 built compat views for seven
--      renamed tables but not this one. Added now, same pattern.
--
--   2. customer_comments / request_comments / route_change_log /
--      route_drop_alerts — genuinely absent. These back customer notes, work
--      order notes, and the route-change reporting panels. Every one of those
--      features is dead in production today.
--
-- Descoped features (training_*, hr_*, employees, partner_*, automation_*) are
-- deliberately NOT recreated — those product areas were cut, and their pages
-- are being removed instead.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. water_bodies — writable compat view over bodies_of_water.
--    Exposes property_id AS location_id, which is the vocabulary the remaining
--    call sites use. It is the only FK-bearing column on the view, so
--    PostgREST can still resolve embeds (no PGRST201).
-- ---------------------------------------------------------------------------
create or replace view public.water_bodies
with (security_invoker = on) as
  select id,
         company_id,
         property_id AS location_id,
         name,
         kind,
         gallons,
         gallons_source,
         gallons_confidence,
         surface_type,
         sanitizer_type,
         active,
         pool_type,
         pool_size,
         chemical_preferences,
         created_at,
         updated_at
    from public.bodies_of_water;

create or replace function public.water_bodies_ins()
returns trigger language plpgsql set search_path = public as $fn$
declare v uuid;
begin
  insert into public.bodies_of_water
    (id, property_id, name, kind, gallons, gallons_source, gallons_confidence,
     surface_type, sanitizer_type, active, pool_type, pool_size, chemical_preferences)
  values
    (coalesce(new.id, gen_random_uuid()), new.location_id,
     coalesce(new.name, 'Pool'), coalesce(new.kind, 'pool'::body_kind),
     -- gallons is NOT NULL: it is the denominator of every chemical dose.
     -- Fall back to the tenant default rather than rejecting the insert.
     coalesce(new.gallons, 15000),
     coalesce(new.gallons_source, 'estimated_manual'::gallons_source),
     new.gallons_confidence, new.surface_type, new.sanitizer_type,
     coalesce(new.active, true), new.pool_type, new.pool_size, new.chemical_preferences)
  returning id into v;
  new.id := v; return new;
end $fn$;

create or replace function public.water_bodies_upd()
returns trigger language plpgsql set search_path = public as $fn$
begin
  update public.bodies_of_water set
    property_id          = coalesce(new.location_id, bodies_of_water.property_id),
    name                 = coalesce(new.name, bodies_of_water.name),
    kind                 = coalesce(new.kind, bodies_of_water.kind),
    gallons              = coalesce(new.gallons, bodies_of_water.gallons),
    gallons_source       = coalesce(new.gallons_source, bodies_of_water.gallons_source),
    gallons_confidence   = new.gallons_confidence,
    surface_type         = new.surface_type,
    sanitizer_type       = new.sanitizer_type,
    active               = coalesce(new.active, bodies_of_water.active),
    pool_type            = new.pool_type,
    pool_size            = new.pool_size,
    chemical_preferences = new.chemical_preferences
  where id = old.id;
  return new;
end $fn$;

create or replace function public.water_bodies_del()
returns trigger language plpgsql set search_path = public as $fn$
begin
  delete from public.bodies_of_water where id = old.id;
  return old;
end $fn$;

drop trigger if exists water_bodies_ins on public.water_bodies;
create trigger water_bodies_ins instead of insert on public.water_bodies
  for each row execute function public.water_bodies_ins();
drop trigger if exists water_bodies_upd on public.water_bodies;
create trigger water_bodies_upd instead of update on public.water_bodies
  for each row execute function public.water_bodies_upd();
drop trigger if exists water_bodies_del on public.water_bodies;
create trigger water_bodies_del instead of delete on public.water_bodies
  for each row execute function public.water_bodies_del();

-- ---------------------------------------------------------------------------
-- 2. customer_comments — notes on a customer, optionally scoped to a property.
--    Backs LeadCommentsPanel, LocationReportsTab and the CustomerDetail
--    timeline.
-- ---------------------------------------------------------------------------
create table if not exists public.customer_comments (
  id          uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  property_id uuid references public.properties(id) on delete set null,
  user_id     uuid references public.profiles(id) on delete set null,
  body        text not null check (length(btrim(body)) > 0),
  created_at  timestamptz not null default now()
);
select public.tenantize('customer_comments', true);
create index if not exists customer_comments_customer_idx
  on public.customer_comments (customer_id, created_at);
create index if not exists customer_comments_property_idx
  on public.customer_comments (property_id, created_at)
  where property_id is not null;

-- ---------------------------------------------------------------------------
-- 3. request_comments — notes on a work order. Backs WorkOrderNotes.
-- ---------------------------------------------------------------------------
create table if not exists public.request_comments (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.requests(id) on delete cascade,
  user_id    uuid references public.profiles(id) on delete set null,
  body       text not null check (length(btrim(body)) > 0),
  created_at timestamptz not null default now()
);
select public.tenantize('request_comments', true);
create index if not exists request_comments_request_idx
  on public.request_comments (request_id, created_at);

-- ---------------------------------------------------------------------------
-- 4. route_change_log — an audit trail of route reassignments.
--    Backs RouteChangeLogPanel and the property timeline.
-- ---------------------------------------------------------------------------
create table if not exists public.route_change_log (
  id                    uuid primary key default gen_random_uuid(),
  property_id           uuid references public.properties(id) on delete cascade,
  action                text not null,
  source                text,
  agent_id              uuid references public.profiles(id) on delete set null,
  previous_agent_id     uuid references public.profiles(id) on delete set null,
  day_of_week           integer check (day_of_week between 0 and 6),
  previous_day_of_week  integer check (previous_day_of_week between 0 and 6),
  route_order           integer,
  previous_route_order  integer,
  actor_id              uuid references public.profiles(id) on delete set null,
  changed_at            timestamptz not null default now()
);
select public.tenantize('route_change_log', true);
create index if not exists route_change_log_property_idx
  on public.route_change_log (property_id, changed_at desc);
create index if not exists route_change_log_agent_idx
  on public.route_change_log (agent_id, changed_at desc);

-- ---------------------------------------------------------------------------
-- 5. route_drop_alerts — flags a tech whose stop count fell sharply.
--    Backs RouteDropAlertsPanel.
-- ---------------------------------------------------------------------------
create table if not exists public.route_drop_alerts (
  id             uuid primary key default gen_random_uuid(),
  agent_id       uuid references public.profiles(id) on delete cascade,
  day_of_week    integer check (day_of_week between 0 and 6),
  previous_count integer not null default 0,
  current_count  integer not null default 0,
  stops_lost     integer not null default 0,
  drop_pct       numeric(5,2),
  severity       text not null default 'info' check (severity in ('info','warning','critical')),
  baseline_date  date,
  acknowledged   boolean not null default false,
  created_at     timestamptz not null default now()
);
select public.tenantize('route_drop_alerts', true);
create index if not exists route_drop_alerts_open_idx
  on public.route_drop_alerts (created_at desc)
  where acknowledged = false;

comment on view  public.water_bodies      is 'Compat view over bodies_of_water; exposes property_id as location_id.';
comment on table public.customer_comments is 'Free-text notes against a customer, optionally a specific property.';
comment on table public.request_comments  is 'Free-text notes against a work order (request).';
comment on table public.route_change_log  is 'Audit trail of route reassignments, for the route change report.';
comment on table public.route_drop_alerts is 'Detected sharp drops in a technician''s stop count.';
