-- ============================================================================
-- Volume seed: a full book of business for the QA tenant "My Pool Company".
-- RUN BY HAND, IN CHUNKS, FROM THE SQL EDITOR (or the Supabase MCP).
-- ============================================================================
--
-- Five rows is not a test. Every list in this app pages, sorts and aggregates,
-- and none of that behaviour is visible against three customers -- the route
-- board looks the same empty as it does broken. This file builds ~1,500
-- customers, ~1,500 pools and the paperwork a real Gulf-coast pool company
-- accumulates around them, so the app can be exercised at the size it will
-- actually be used at.
--
-- IDEMPOTENT. Every seeded row's primary key is md5('seedvol/<stable key>'),
-- so a re-run collides with itself and `on conflict (id) do nothing` swallows
-- it. That is what makes chunking safe: if chunk 3 of 5 dies halfway, re-run
-- chunk 3. It also means the generators are pure functions of the row index --
-- nothing calls random(), because a "realistic" seed you cannot reproduce is
-- just noise you cannot diff.
--
-- REVERSIBLE. Everything seeded is reachable from a customer carrying the tag
-- 'seed:volume' or a property whose property_code starts 'SV-'. To remove it
-- all, run seed-volume-book-teardown.sql. A volume seed nobody can undo is a
-- liability, so the undo ships with it.
--
-- TENANT FENCE. seed_volume.target() hard-codes the QA tenant id AND checks its
-- name before returning it. Florida's Best Pools is a live book with real
-- customers in the same database; the fence is there so a careless copy-paste
-- of a company id cannot end up pointing at it.
--
-- ---------------------------------------------------------------------------
-- HOW TO RUN (each call returns rows written; all are re-runnable):
--
--   select seed_volume.prepare();                  -- plan headroom, see below
--   select seed_volume.gen_customers(1, 500);      -- 3 chunks
--   select seed_volume.gen_customers(501, 1000);
--   select seed_volume.gen_customers(1001, 1500);
--   select seed_volume.gen_properties(1, 500);     -- 3 chunks (auto-pools!)
--   select seed_volume.gen_properties(501, 1000);
--   select seed_volume.gen_properties(1001, 1500);
--   select seed_volume.gen_water(1, 750);          -- 2 chunks
--   select seed_volume.gen_water(751, 1500);
--   select seed_volume.gen_service(1, 750);        -- 2 chunks
--   select seed_volume.gen_service(751, 1500);
--   select seed_volume.number_routes();            -- stop numbers, once
--   select seed_volume.gen_visits(current_date - 21, current_date - 15);   -- one
--   select seed_volume.gen_visits(current_date - 14, current_date -  8);   -- week
--   select seed_volume.gen_visits(current_date -  7, current_date -  1);   -- per
--   select seed_volume.gen_visits(current_date,      current_date +  6);   -- chunk
--   select seed_volume.gen_visits(current_date +  7, current_date + 13);
--   select seed_volume.gen_work_orders(1, 1500);
--   select seed_volume.gen_quotes(1, 1500);
--   select seed_volume.gen_jobs(1, 1500);
--   select seed_volume.gen_invoices(1, 750);       -- 2 chunks (+ payments)
--   select seed_volume.gen_invoices(751, 1500);
--
-- A chunk is sized so no single statement runs long enough to hit a statement
-- timeout; the visit generator is the heavy one and is chunked by date window
-- rather than by customer because that is how the data actually divides. Order
-- matters between generators, not within them: properties need customers, the
-- route board needs agreements, visits need assignments with stop numbers.
--
-- Widening the window later is just another gen_visits() call -- and note that
-- the nightly materialize-visits job will keep extending the seeded routes
-- forward on its own once they exist, exactly as it does for a real tenant.
-- ============================================================================

create schema if not exists seed_volume;

-- Remembers what we changed OUTSIDE our own rows (currently just the plan), so
-- teardown can put it back instead of guessing.
create table if not exists seed_volume.meta (
  k         text primary key,
  v         text,
  noted_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Deterministic primitives.
--
-- Every varying value in this file is md5 of a stable key. Same key, same
-- value, forever -- which is what lets a half-finished chunk be re-run, and
-- lets the customer's billing address and their first property's address be
-- derived independently and still agree.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.h(p_key text) returns bigint
language sql immutable as $$
  -- 60 bits keeps the result comfortably non-negative as a bigint.
  select ('x' || substr(md5(p_key), 1, 15))::bit(60)::bigint;
$$;

create or replace function seed_volume.pick(p_arr text[], p_key text) returns text
language sql immutable as $$
  select p_arr[1 + (seed_volume.h(p_key) % array_length(p_arr, 1))];
$$;

create or replace function seed_volume.id(p_key text) returns uuid
language sql immutable as $$
  select md5('seedvol/' || p_key)::uuid;
$$;

create or replace function seed_volume.target() returns uuid
language plpgsql stable as $$
declare
  v_id uuid := 'b3e9ffcb-5f2f-43bd-a2de-01b3b3698833';
begin
  if not exists (select 1 from public.companies c where c.id = v_id and c.name = 'My Pool Company') then
    raise exception 'seed target % is not the QA tenant -- refusing to write', v_id
      using errcode = 'insufficient_privilege';
  end if;
  return v_id;
end $$;

drop type if exists seed_volume.addr_t cascade;
create type seed_volume.addr_t as (
  line1 text, city text, state text, zip text, lat double precision, lng double precision
);

-- One address generator, used for both the customer's billing address and the
-- property it belongs to, so those two agree without either reading the other.
create or replace function seed_volume.addr(p_key text) returns seed_volume.addr_t
language plpgsql immutable as $$
declare
  cities text[] := array['Sarasota','Bradenton','Venice','Osprey','Nokomis','North Port','Englewood',
                         'Port Charlotte','Punta Gorda','Cape Coral','Fort Myers','Naples',
                         'Bonita Springs','Tampa','St. Petersburg','Clearwater','Palm Harbor',
                         'Lakewood Ranch','Palmetto','Parrish','Ellenton','Siesta Key','Longboat Key','Bradenton Beach'];
  zips   text[] := array['34231','34209','34285','34229','34275','34287','34223',
                         '33952','33950','33904','33907','34109',
                         '34135','33629','33710','33759','34683',
                         '34202','34221','34219','34222','34242','34228','34217'];
  lats double precision[] := array[27.336,27.498,27.099,27.196,27.121,27.044,26.962,
                                   26.976,26.929,26.562,26.621,26.209,
                                   26.339,27.925,27.796,27.965,28.078,
                                   27.412,27.521,27.585,27.522,27.267,27.393,27.468];
  lngs double precision[] := array[-82.530,-82.574,-82.454,-82.489,-82.444,-82.235,-82.352,
                                   -82.090,-82.050,-81.949,-81.884,-81.769,
                                   -81.778,-82.458,-82.679,-82.800,-82.764,
                                   -82.417,-82.572,-82.424,-82.527,-82.548,-82.649,-82.706];
  streets text[] := array['Bayshore Rd','Manatee Ave W','Whitfield Ave','Gulf Gate Dr','Clark Rd',
                          'Beneva Rd','Honore Ave','Cattlemen Rd','Fruitville Rd','Palmer Blvd',
                          'Bee Ridge Rd','Tamiami Trl','Jacaranda Blvd','Sawgrass Dr','Heron Cove Ct',
                          'Egret Ln','Mangrove Point Rd','Coquina Way','Pelican Bay Dr','Sabal Palm Dr',
                          'Live Oak Ln','Osprey Ridge Rd','Waterside Way','Coral Reef Ct','Seagrape Ln',
                          'Hibiscus St','Bougainvillea Ave','Flamingo Dr','Marlin Ct','Tarpon Way',
                          'Snook Ln','Cypress Point Dr','Windward Cir','Anchorage Ct','Mariners Way'];
  i int := 1 + (seed_volume.h(p_key || ':city') % array_length(cities, 1));
  h1 bigint := seed_volume.h(p_key || ':house');
  h2 bigint := seed_volume.h(p_key || ':unit');
  v_line text;
begin
  v_line := (100 + (h1 % 9800))::text || ' ' || seed_volume.pick(streets, p_key || ':street');
  -- A slice of the book is condo and villa work; those addresses carry a unit.
  if (h2 % 100) < 14 then
    v_line := v_line || ', Unit ' || (1 + (h2 % 40))::text;
  end if;

  return (
    v_line,
    cities[i],
    'FL',
    zips[i],
    lats[i] + ((seed_volume.h(p_key || ':lat') % 1600) - 800) / 10000.0,
    lngs[i] + ((seed_volume.h(p_key || ':lng') % 1600) - 800) / 10000.0
  )::seed_volume.addr_t;
end $$;

-- ---------------------------------------------------------------------------
-- prepare(): the free plan caps a company at 10 pools (enforce_pool_limit), and
-- no company with 1,500 pools is on the free plan anyway. Move the QA tenant to
-- growth -- which plan_pool_limit() treats as uncapped -- and remember what it
-- was so teardown can put it back.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.prepare() returns text
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_plan    text;
begin
  select plan into v_plan from public.companies where id = v_company;

  insert into seed_volume.meta (k, v) values ('plan_before_seed', v_plan)
  on conflict (k) do nothing;   -- first run wins: a re-run must not record 'growth'

  update public.companies set plan = 'growth' where id = v_company and plan <> 'growth';

  return format('plan was %s, now growth (pool cap lifted)', v_plan);
end $$;

-- ---------------------------------------------------------------------------
-- Customers. Leads get no property (they have not signed yet); archived ones
-- keep theirs but the property is switched off, which is what the app expects
-- to see behind an archived client.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_customers(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_rows int;
  firsts  text[] := array['Michael','Jennifer','Robert','Linda','David','Karen','James','Patricia','John','Barbara',
                          'Carlos','Maria','Luis','Ana','Jose','Rosa','William','Susan','Thomas','Nancy',
                          'Daniel','Lisa','Anthony','Sandra','Mark','Donna','Steven','Carol','Kevin','Michelle',
                          'Brian','Amy','Eric','Kimberly','Ronald','Deborah','Gary','Sharon','Frank','Cynthia',
                          'Raymond','Angela','Dennis','Melissa','Jerry','Brenda','Walter','Diane','Peter','Joyce'];
  lasts   text[] := array['Alvarez','Brennan','Castellano','Delgado','Emerson','Ferrara','Gallagher','Hidalgo','Iverson','Jimenez',
                          'Kowalski','Lombardi','Marchetti','Nunez','Ortega','Pappas','Quintero','Rodriguez','Salazar','Thibodeaux',
                          'Underwood','Vasquez','Whitaker','Yarborough','Zambrano','Novak','Doyle','Fitzgerald','Hutchins','McAllister',
                          'Renfro','Sizemore','Tillman','Vandergriff','Wexler','Bouchard','Caldwell','DeSantis','Escobar','Fontaine',
                          'Guerrero','Hargrove','Ingram','Jankowski','Kirkland','Ledbetter','Mancuso','Ngo','Ostrander','Petrucci'];
  cpre    text[] := array['Bayshore','Sandpiper','Coquina','Mangrove','Palm Grove','Sunset Cove','Heron Bay','Tarpon Point',
                          'Gulfview','Whitfield','Siesta Sands','Manatee Landing','Osprey Ridge','Pelican Cove','Sabal Key'];
  csuf    text[] := array['HOA','Condominium Association','Resort & Spa','Inn & Suites','Apartments','Athletic Club',
                          'RV Resort','Villas HOA','Beach Club','Community Association','Property Group','Rentals LLC'];
  domains text[] := array['gmail.com','yahoo.com','comcast.net','hotmail.com','outlook.com','aol.com','verizon.net'];
  areas   text[] := array['941','727','813','239','863','352'];
  sources text[] := array['Google','Referral','Facebook','Yard Sign','Nextdoor','Repeat Customer','Angi','Truck Wrap','Realtor','Walk-in'];
  pipes   text[] := array['new','contacted','quoted','follow_up','won','lost'];
  notes_a text[] := array['Prefers a text the morning of service.','Dog in the yard -- friendly, but call ahead.',
                          'Snowbird: away May through October.','Gate code changes every quarter, check before heading out.',
                          'Wants chemicals logged on every visit report.','Screen cage over the pool, heavy pollen in spring.',
                          'Billing goes to the property manager, not the owner.','Do not run the heater without asking.',
                          NULL, NULL, NULL, NULL];
begin
  insert into public.customers (
    id, company_id, name, first_name, last_name, business_name, customer_type, name_source,
    email, phone, alt_phone, address, billing_line2, city, state, zip, customer_code,
    status, lead_pipeline_status, lead_source, tags, notes,
    created_at, updated_at, last_activity_at, autopay_enabled, idempotency_key
  )
  select
    seed_volume.id('cust:' || n),
    v_company,
    -- name is overwritten by trg_sync_customer_display_name; it is NOT NULL, so
    -- it still has to arrive with something in it.
    case when v.is_comm then v.biz else v.fname || ' ' || v.lname end,
    v.fname,
    v.lname,
    case when v.is_comm then v.biz end,
    case when v.is_comm then 'commercial' else 'residential' end,
    case when v.is_comm then 'company' else 'contact' end,
    case when (v.hmail % 100) < 12 then null
         else (lower(left(v.fname, 1) || v.lname) || v.mailno::text || '@' ||
               seed_volume.pick(domains, 'c' || n || ':dom'))::citext end,
    -- exchange and line number come off different hashes on purpose: derive both
    -- from one and every phone in the book quietly rhymes with itself.
    seed_volume.pick(areas, 'c' || n || ':ac') || '-' || (200 + (seed_volume.h('c' || n || ':ph1') % 700))::text
      || '-' || lpad((seed_volume.h('c' || n || ':ph2') % 10000)::text, 4, '0'),
    case when (v.hnum % 100) < 22
         then seed_volume.pick(areas, 'c' || n || ':ac2') || '-' || (200 + (seed_volume.h('c' || n || ':ph3') % 700))::text
              || '-' || lpad((seed_volume.h('c' || n || ':ph4') % 10000)::text, 4, '0') end,
    a.line1, null, a.city, a.state, a.zip,
    'C-' || lpad(v.uniq::text, 4, '0'),
    v.status::customer_status,
    case when v.status = 'lead' then seed_volume.pick(pipes, 'c' || n || ':pipe') end,
    seed_volume.pick(sources, 'c' || n || ':src'),
    case when (v.hnum % 100) < 8  then array['seed:volume','vip']
         when (v.hnum % 100) < 20 then array['seed:volume','snowbird']
         else array['seed:volume'] end,
    seed_volume.pick(notes_a, 'c' || n || ':note'),
    v.created,
    v.created,
    greatest(v.created, now() - ((seed_volume.h('c' || n || ':act') % 400) || ' days')::interval),
    (v.hnum % 100) < 38,
    'seedvol:cust:' || n
  from generate_series(p_from, p_to) n
  cross join lateral (
    select
      seed_volume.pick(firsts, 'c' || n || ':f')                                as fname,
      seed_volume.pick(lasts,  'c' || n || ':l')                                as lname,
      seed_volume.pick(cpre,   'c' || n || ':cp') || ' ' ||
        seed_volume.pick(csuf, 'c' || n || ':cs')                               as biz,
      (seed_volume.h('c' || n || ':type')  % 100) < 11                          as is_comm,
      case when (seed_volume.h('c' || n || ':status') % 100) < 10 then 'lead'
           when (seed_volume.h('c' || n || ':status') % 100) < 14 then 'archived'
           else 'active' end                                                    as status,
      seed_volume.h('c' || n || ':num')                                         as hnum,
      seed_volume.h('c' || n || ':mail')                                        as hmail,
      -- 7919 and 4409 are both coprime to 9973, so n -> uniq and n -> mailno are
      -- each injective: customer codes and email addresses stay unique (both are
      -- uniquely indexed) without looking counted. Two different multipliers so
      -- a customer's code is not also sitting inside their email address.
      (n * 7919) % 9973                                                         as uniq,
      (n * 4409) % 9973                                                         as mailno,
      now() - ((seed_volume.h('c' || n || ':born') % 1100) || ' days')::interval
            - ((seed_volume.h('c' || n || ':hour') % 540) || ' minutes')::interval as created
  ) v
  cross join lateral seed_volume.addr('prop:' || n || ':1') a
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------
-- Properties. One each for most, a second for the rental or the beach house,
-- a third for the handful of people who own a small block of them.
--
-- NOTE: create_default_body_of_water fires on every insert here and creates the
-- pool. That is where the ~1,500 pools come from -- gen_water() then dresses
-- them up. Nothing in this file inserts a kind='pool' row, which is how the
-- count stays at one pool per property instead of two.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_properties(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_rows int;
  nicks   text[] := array['Rental','Beach House','Guest House','Duplex','Vacation Home','North Unit'];
  petinfo text[] := array['Two labs, both friendly.','Cat gets out -- keep the gate shut.','Dog is fine once he sees the truck.',
                          'Puppy, jumps. Latch the pool gate behind you.'];
  access  text[] := array['Gate on the left side of the house.','Enter through the side yard, not the lanai.',
                          'Equipment pad behind the hedge on the north wall.','Call from the callbox, unit code is on file.',
                          'Key hidden under the second planter (owner asked us to note this).',NULL,NULL,NULL];
  svcnote text[] := array['Salt cell cleaned every 90 days.','Heavy oak drop Nov-Jan, budget extra time.',
                          'Owner runs the pump 8am-4pm.','Pressure-side cleaner, bag needs emptying most weeks.',
                          'Waterfall valve stays closed unless asked.',NULL,NULL,NULL,NULL];
  times   text[] := array['Morning','Afternoon','Before 10am','After 2pm','Any time'];
begin
  insert into public.properties (
    id, company_id, customer_id, nickname, line1, line2, city, state, postal_code,
    latitude, longitude, gate_code, access_notes, property_code, zone,
    pet_info, service_notes, preferred_time, send_visit_reports,
    has_screen_enclosure, heavy_debris_load, active, created_at, updated_at
  )
  select
    seed_volume.id('prop:' || n || ':' || k),
    v_company,
    c.id,
    case when k > 1 then seed_volume.pick(nicks, 'p' || n || ':' || k || ':nick') end,
    a.line1, null, a.city, a.state, a.zip, a.lat, a.lng,
    case when (seed_volume.h('p' || n || ':' || k || ':gate') % 100) < 34
         then '#' || (1000 + (seed_volume.h('p' || n || ':' || k || ':gc') % 8999))::text end,
    seed_volume.pick(access, 'p' || n || ':' || k || ':acc'),
    'SV-' || n || '-' || k,
    a.city,                                    -- routes are grouped by town here
    case when (seed_volume.h('p' || n || ':' || k || ':pet') % 100) < 17
         then seed_volume.pick(petinfo, 'p' || n || ':' || k || ':pi') end,
    seed_volume.pick(svcnote, 'p' || n || ':' || k || ':sn'),
    seed_volume.pick(times,   'p' || n || ':' || k || ':pt'),
    (seed_volume.h('p' || n || ':' || k || ':rep') % 100) < 78,
    (seed_volume.h('p' || n || ':' || k || ':cage') % 100) < 55,
    (seed_volume.h('p' || n || ':' || k || ':deb') % 100) < 31,
    c.status <> 'archived',
    c.created_at + interval '2 days',
    c.created_at + interval '2 days'
  from generate_series(p_from, p_to) n
  join public.customers c
    on c.id = seed_volume.id('cust:' || n) and c.company_id = v_company
  cross join generate_series(1, 3) k
  cross join lateral seed_volume.addr('prop:' || n || ':' || k) a
  where c.status <> 'lead'                     -- a lead has not got a pool from us yet
    and (k = 1
      or (k = 2 and (seed_volume.h('c' || n || ':p2') % 100) < 8)
      or (k = 3 and (seed_volume.h('c' || n || ':p3') % 100) < 2))
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------
-- Water. The pool already exists (trigger); this gives it a size, a surface and
-- a sanitizer, then adds the spas and the odd fountain.
--
-- pool_type is deliberately left NULL on a slice of the book: NULL is the
-- "Please select" state in the UI and it needs to be exercised, not defaulted.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_water(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_upd int; v_ins int;
  surfaces  text[] := array['Diamond Brite','Pebble Tec','Marcite','Fiberglass','Vinyl liner','Quartz','Tile'];
  sanitizer text[] := array['Chlorine','Salt','Salt','Chlorine','Bromine','Mineral + chlorine','UV + chlorine'];
  resnames  text[] := array['Pool','Pool','Pool','Backyard Pool','Screened Pool','Lap Pool'];
  comnames  text[] := array['Main Pool','Resort Pool','Community Pool','Lap Pool','Clubhouse Pool'];
begin
  -- Dress the trigger-created pool.
  update public.bodies_of_water b set
    name         = case when c.customer_type = 'commercial'
                        then seed_volume.pick(comnames, 'w' || p.property_code || ':nm')
                        else seed_volume.pick(resnames, 'w' || p.property_code || ':nm') end,
    gallons      = g.gal,
    pool_size    = to_char(g.gal, 'FM999,999') || ' gal',
    pool_type    = case when (seed_volume.h('w' || p.property_code || ':pt') % 100) < 7 then null
                        when c.customer_type = 'commercial' then 'commercial'
                        else 'residential' end,
    surface_type = seed_volume.pick(surfaces,  'w' || p.property_code || ':sf'),
    sanitizer_type = seed_volume.pick(sanitizer, 'w' || p.property_code || ':sz'),
    gallons_source = case when (seed_volume.h('w' || p.property_code || ':gs') % 100) < 18
                          then 'measured'::gallons_source else 'estimated_manual'::gallons_source end,
    chemical_preferences = case when (seed_volume.h('w' || p.property_code || ':cp') % 100) < 15
                                then 'Liquid chlorine only -- owner does not want tabs.' end
  from public.properties p
  join public.customers c on c.id = p.customer_id
  cross join lateral (
    select case when c.customer_type = 'commercial'
                then 40000 + (seed_volume.h('w' || p.property_code || ':gal') % 80) * 1000
                else  8000 + (seed_volume.h('w' || p.property_code || ':gal') % 44) *  500 end as gal
  ) g
  where b.property_id = p.id
    and b.kind = 'pool'
    and b.company_id = v_company
    and p.property_code = any (
      select 'SV-' || n || '-' || k from generate_series(p_from, p_to) n cross join generate_series(1,3) k
    );
  get diagnostics v_upd = row_count;

  -- Spas and water features, on the properties that would have them.
  insert into public.bodies_of_water (id, company_id, property_id, name, kind, gallons, gallons_source, surface_type, sanitizer_type, pool_type, pool_size, created_at)
  select
    seed_volume.id('bow:' || p.property_code || ':' || x.suffix),
    v_company, p.id, x.nm, x.kind, x.gal, 'estimated_manual',
    seed_volume.pick(surfaces, 'w' || p.property_code || ':' || x.suffix || ':sf'),
    seed_volume.pick(sanitizer, 'w' || p.property_code || ':' || x.suffix || ':sz'),
    case when (seed_volume.h('w' || p.property_code || ':pt') % 100) < 7 then null
         when c.customer_type = 'commercial' then 'commercial' else 'residential' end,
    x.gal::text || ' gal',
    p.created_at
  from public.properties p
  join public.customers c on c.id = p.customer_id
  cross join lateral (
    select 'spa' as suffix, 'Spa' as nm, 'spa'::body_kind as kind,
           400 + (seed_volume.h('w' || p.property_code || ':spagal') % 12) * 50 as gal
    where (seed_volume.h('w' || p.property_code || ':spa') % 100) < 12
    union all
    select 'wf', case when (seed_volume.h('w' || p.property_code || ':wfn') % 2) = 0 then 'Fountain' else 'Waterfall' end,
           'water_feature'::body_kind,
           150 + (seed_volume.h('w' || p.property_code || ':wfgal') % 10) * 50
    where (seed_volume.h('w' || p.property_code || ':wf') % 1000) < 22
  ) x
  where p.company_id = v_company
    and p.property_code = any (
      select 'SV-' || n || '-' || k from generate_series(p_from, p_to) n cross join generate_series(1,3) k
    )
  on conflict (id) do nothing;
  get diagnostics v_ins = row_count;

  return v_upd + v_ins;
end $$;

-- ---------------------------------------------------------------------------
-- Service agreements and the route board.
--
-- The multi-day model is the thing to get right: route_assignments holds ONE
-- ROW PER WEEKDAY, so a Mon/Wed/Fri pool is three rows carrying the same
-- three_times_weekly label. The label says how many weekdays to expect, the
-- rows say which ones -- nothing here tries to turn 3x into an interval.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_service(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_tech    uuid;
  v_mgr     uuid;
  v_sa int; v_ra int;
begin
  select id into v_tech from public.profiles where company_id = v_company and role = 'tech'       order by created_at limit 1;
  select id into v_mgr  from public.profiles where company_id = v_company and role = 'dispatcher' order by created_at limit 1;

  -- Agreements first: locations.visit_frequency and service_cost read from here.
  insert into public.service_agreements (
    id, company_id, customer_id, property_id, rate_cents, rate_type, frequency,
    bill_in_advance, autopay_enabled, status, start_date, notes, created_at, updated_at
  )
  select
    seed_volume.id('sa:' || p.property_code),
    v_company, p.customer_id, p.id,
    f.rate,
    rt.rate_type::rate_type,
    f.freq::visit_frequency,
    -- chems_bill_in_arrears: you cannot bill for chemicals you have not put in
    -- the pool yet, so per_month_plus_chems is always billed behind.
    (seed_volume.h('sa' || p.property_code || ':adv') % 100) < 25
      and rt.rate_type <> 'per_month_plus_chems',
    coalesce(c.autopay_enabled, false),
    'active'::agreement_status,
    (p.created_at + interval '3 days')::date,
    null,
    p.created_at, p.created_at
  from public.properties p
  join public.customers c on c.id = p.customer_id
  cross join lateral (
    select
      case
        when (seed_volume.h('sa' || p.property_code || ':fq') % 1000) < 620 then 'weekly'
        when (seed_volume.h('sa' || p.property_code || ':fq') % 1000) < 740 then 'biweekly'
        when (seed_volume.h('sa' || p.property_code || ':fq') % 1000) < 825 then 'monthly'
        when (seed_volume.h('sa' || p.property_code || ':fq') % 1000) < 905 then 'twice_weekly'
        when (seed_volume.h('sa' || p.property_code || ':fq') % 1000) < 955 then 'three_times_weekly'
        when (seed_volume.h('sa' || p.property_code || ':fq') % 1000) < 975 then 'four_times_weekly'
        else 'custom' end as freq
  ) f0
  cross join lateral (
    select f0.freq as freq,
           case when c.customer_type = 'commercial'
                then 45000 + (seed_volume.h('sa' || p.property_code || ':rate') % 28) * 5000
                when f0.freq = 'monthly'  then  6500 + (seed_volume.h('sa' || p.property_code || ':rate') % 12) * 250
                when f0.freq = 'biweekly' then  8500 + (seed_volume.h('sa' || p.property_code || ':rate') % 14) * 250
                when f0.freq in ('twice_weekly','three_times_weekly','four_times_weekly')
                                          then 24000 + (seed_volume.h('sa' || p.property_code || ':rate') % 30) * 1000
                else 12000 + (seed_volume.h('sa' || p.property_code || ':rate') % 32) * 250 end as rate
  ) f
  cross join lateral (
    select case when f.freq in ('twice_weekly','three_times_weekly','four_times_weekly') and c.customer_type <> 'commercial'
                     then 'per_month_plus_chems'
                when (seed_volume.h('sa' || p.property_code || ':rt') % 100) < 12 then 'per_stop'
                when (seed_volume.h('sa' || p.property_code || ':rt') % 100) < 30 then 'chems_included'
                else 'per_month' end as rate_type
  ) rt
  where p.company_id = v_company
    and p.active
    and c.status = 'active'
    and (seed_volume.h('sa' || p.property_code || ':svc') % 100) < 85   -- the rest are repair-only clients
    and p.property_code = any (
      select 'SV-' || n || '-' || k from generate_series(p_from, p_to) n cross join generate_series(1,3) k
    )
  on conflict (id) do nothing;
  get diagnostics v_sa = row_count;

  -- Then one assignment row per weekday that agreement implies.
  insert into public.route_assignments (
    id, company_id, property_id, service_agreement_id, agent_id, day_of_week,
    route_order, visit_frequency, anchor_date, active, start_date, created_at, updated_at
  )
  select
    seed_volume.id('ra:' || p.property_code || ':' || d.dow),
    v_company, p.id, sa.id,
    case when (seed_volume.h('ra' || p.property_code || ':ag') % 100) < 62 then v_tech
         when (seed_volume.h('ra' || p.property_code || ':ag') % 100) < 88 then v_mgr
         else null end,                                    -- some stops sit unassigned, as they do
    d.dow,
    0,                                                     -- number_routes() renumbers these
    sa.frequency,
    -- Anchor on a date whose weekday matches, so the every-2nd / every-4th week
    -- arithmetic in gen_visits() lands on real service days.
    (date_trunc('week', current_date - interval '400 days')::date + (d.dow - 1)),
    true,
    sa.start_date,
    sa.created_at, sa.created_at
  from public.service_agreements sa
  join public.properties p on p.id = sa.property_id
  cross join lateral (
    -- base weekday, then the extra days a 2x/3x/4x schedule needs
    select 1 + (seed_volume.h('ra' || p.property_code || ':d0') % 5) as d0
  ) b
  cross join lateral (
    select unnest(
      case sa.frequency
        when 'twice_weekly'       then array[b.d0, 1 + ((b.d0 + 2) % 5)]
        when 'three_times_weekly' then array[1, 3, 5]
        when 'four_times_weekly'  then array[1, 2, 4, 5]
        else array[b.d0]
      end
    )::smallint as dow
  ) d
  where sa.company_id = v_company
    and p.property_code like 'SV-%'
    and p.property_code = any (
      select 'SV-' || n || '-' || k from generate_series(p_from, p_to) n cross join generate_series(1,3) k
    )
  on conflict (id) do nothing;
  get diagnostics v_ra = row_count;

  return v_sa + v_ra;
end $$;

-- ---------------------------------------------------------------------------
-- Stop numbers. route_order is the printed stop number on the tech's board, so
-- it has to be contiguous within a (tech, weekday). Seeded stops are numbered
-- AFTER whatever the tenant already had on that day -- this seed does not get
-- to renumber rows it did not create.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.number_routes() returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_rows int;
begin
  with existing as (
    select ra.agent_id, ra.day_of_week, max(ra.route_order) as top
    from public.route_assignments ra
    join public.properties p on p.id = ra.property_id
    where ra.company_id = v_company and ra.active and coalesce(p.property_code, '') not like 'SV-%'
    group by 1, 2
  ),
  seeded as (
    select ra.id, ra.agent_id, ra.day_of_week,
           row_number() over (partition by ra.agent_id, ra.day_of_week order by p.zone, p.line1, ra.id) as rn
    from public.route_assignments ra
    join public.properties p on p.id = ra.property_id
    where ra.company_id = v_company and ra.active and p.property_code like 'SV-%'
  )
  update public.route_assignments ra
     set route_order = s.rn + coalesce(e.top, 0)
    from seeded s
    left join existing e
      on e.day_of_week = s.day_of_week and e.agent_id is not distinct from s.agent_id
   where ra.id = s.id and ra.route_order is distinct from s.rn + coalesce(e.top, 0);

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------
-- Visits. Derived from the assignments the same way the materializer does it:
-- biweekly => every 2nd matching weekday, monthly => every 4th, everything else
-- (including 2x/3x/4x, whose extra days are extra ROWS) => every one.
--
-- Past visits are mostly completed, with the skips and cancellations a real
-- board carries; today is half-worked; the future is scheduled.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_visits(p_from date, p_to date) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_rows int;
  skips text[] := array['Gate locked, no code on file','Dog loose in the yard','Owner asked us to skip this week',
                        'Storm -- pool unsafe to service','Nobody home and side gate padlocked'];
  tnote text[] := array['Chlorine low, added 2 gal liquid.','Brushed walls, emptied both baskets.',
                        'Salt cell reading low, may need cleaning next visit.','Water clear, chemistry balanced.',
                        'Filter pressure up 3 psi, will backwash next week.','Heavy leaf load, took extra 15 min.',
                        NULL, NULL, NULL];
begin
  insert into public.visits (
    id, company_id, property_id, route_assignment_id, service_agreement_id, agent_id,
    scheduled_date, status, visit_type, started_at, completed_at, duration_minutes,
    tech_notes, route_order, scheduled_time, skip_reason, created_at, updated_at
  )
  select
    seed_volume.id('visit:' || ra.id || ':' || dd.d::text),
    v_company, ra.property_id, ra.id, ra.service_agreement_id, ra.agent_id,
    dd.d,
    s.status::visit_status,
    'recurring'::visit_type,
    case when s.status in ('completed','in_progress') then dd.d + (time '07:45') + ((seed_volume.h('v' || ra.id || dd.d::text || ':st') % 300) || ' minutes')::interval end,
    case when s.status = 'completed' then dd.d + (time '08:20') + ((seed_volume.h('v' || ra.id || dd.d::text || ':en') % 330) || ' minutes')::interval end,
    case when s.status = 'completed' then 20 + (seed_volume.h('v' || ra.id || dd.d::text || ':dur') % 36)::int end,
    case when s.status = 'completed' then seed_volume.pick(tnote, 'v' || ra.id || dd.d::text || ':note') end,
    ra.route_order,
    lpad((7 + (ra.route_order % 8))::text, 2, '0') || ':' || case when (ra.route_order % 2) = 0 then '00' else '30' end,
    case when s.status = 'skipped' then seed_volume.pick(skips, 'v' || ra.id || dd.d::text || ':sk') end,
    dd.d + time '06:00', dd.d + time '06:00'
  from public.route_assignments ra
  join public.properties p on p.id = ra.property_id and p.property_code like 'SV-%'
  cross join lateral (
    select generate_series(p_from, p_to, interval '1 day')::date as d
  ) dd
  cross join lateral (
    select case ra.visit_frequency when 'biweekly' then 2 when 'monthly' then 4 else 1 end as every
  ) f
  cross join lateral (
    select case
      when dd.d <  current_date then
        case when (seed_volume.h('v' || ra.id || dd.d::text || ':s') % 100) < 86 then 'completed'
             when (seed_volume.h('v' || ra.id || dd.d::text || ':s') % 100) < 92 then 'skipped'
             when (seed_volume.h('v' || ra.id || dd.d::text || ':s') % 100) < 96 then 'cancelled'
             else 'scheduled' end
      when dd.d = current_date then
        case when (seed_volume.h('v' || ra.id || dd.d::text || ':s') % 100) < 15 then 'in_progress'
             when (seed_volume.h('v' || ra.id || dd.d::text || ':s') % 100) < 45 then 'completed'
             else 'scheduled' end
      else 'scheduled' end as status
  ) s
  where ra.company_id = v_company
    and ra.active
    and extract(dow from dd.d)::int = ra.day_of_week
    and mod(((dd.d - ra.anchor_date) / 7)::int, f.every) = 0
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------
-- Work orders -- the inbound request queue. Leads raise these too (that is
-- often how they become customers), so they are not filtered out here.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_work_orders(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_rows int;
  titles text[] := array['Pump not priming','Green pool after the storm','Heater will not fire','Salt cell error code',
                         'Leak at the pump seal','Cracked skimmer lid','Cloudy water','Filter pressure high',
                         'Automation timer stuck','Pool light out','Scale on the tile line','Deck jets not working',
                         'Chlorinator empty','Cleaner not moving','Air in the pump basket','Spa will not heat',
                         'Cracked return fitting','Pool losing an inch a day'];
  srcs   text[] := array['phone','web form','email','text','tech','referral'];
  types  text[] := array['repair','service call','warranty','inspection','green-to-clean'];
begin
  insert into public.work_orders (
    id, company_id, customer_id, property_id, title, description, status, priority,
    source, work_order_type, requested_date, due_date, scheduled_date, created_at, updated_at, triaged_at
  )
  select
    seed_volume.id('wo:' || n || ':' || w.i),
    v_company, c.id,
    (select p.id from public.properties p where p.customer_id = c.id order by p.property_code limit 1),
    seed_volume.pick(titles, 'wo' || n || w.i || ':t'),
    'Customer reports: ' || lower(seed_volume.pick(titles, 'wo' || n || w.i || ':t')) || '. Asked for a look this week.',
    st.status::work_order_status,
    (case when (seed_volume.h('wo' || n || w.i || ':pr') % 100) < 8  then 'urgent'
          when (seed_volume.h('wo' || n || w.i || ':pr') % 100) < 26 then 'high'
          when (seed_volume.h('wo' || n || w.i || ':pr') % 100) < 88 then 'normal'
          else 'low' end)::job_priority,
    seed_volume.pick(srcs,  'wo' || n || w.i || ':s'),
    seed_volume.pick(types, 'wo' || n || w.i || ':ty'),
    req.d,
    req.d + ((3 + (seed_volume.h('wo' || n || w.i || ':due') % 12)) || ' days')::interval,
    case when st.status in ('scheduled','converted') then req.d + ((2 + (seed_volume.h('wo' || n || w.i || ':sch') % 9)) || ' days')::interval end,
    req.d + time '09:12', req.d + time '09:12',
    case when st.status <> 'new' then req.d + time '11:40' end
  from generate_series(p_from, p_to) n
  join public.customers c on c.id = seed_volume.id('cust:' || n) and c.company_id = v_company
  cross join lateral (select i from generate_series(1, 2) i) w
  cross join lateral (
    select (current_date - ((seed_volume.h('wo' || n || w.i || ':d') % 120))::int) as d
  ) req
  cross join lateral (
    select case
      when (seed_volume.h('wo' || n || w.i || ':st') % 100) < 14 then 'new'
      when (seed_volume.h('wo' || n || w.i || ':st') % 100) < 30 then 'triaged'
      when (seed_volume.h('wo' || n || w.i || ':st') % 100) < 48 then 'scheduled'
      when (seed_volume.h('wo' || n || w.i || ':st') % 100) < 72 then 'converted'
      when (seed_volume.h('wo' || n || w.i || ':st') % 100) < 92 then 'closed'
      else 'cancelled' end as status
  ) st
  where (w.i = 1 and (seed_volume.h('c' || n || ':wo1') % 100) < 16)
     or (w.i = 2 and (seed_volume.h('c' || n || ':wo2') % 100) < 4)
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------
-- Quotes, in every state the enum has -- including the ones nobody creates by
-- hand (expired, converted), because those are exactly the ones whose screens
-- never get looked at.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_quotes(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_q int; v_l int;
  items text[] := array['Variable-speed pump replacement (IntelliFlo VSF)','Cartridge filter replacement',
                        'Salt cell replacement','Gas heater install, 400k BTU','Acid wash and drain',
                        'Resurface -- Diamond Brite','LED light retrofit','Tile line bead-blast',
                        'Automation upgrade (EasyTouch)','Leak detection service','Timer replacement',
                        'Filter cartridge set','Pool heat pump install','Main drain cover replacement',
                        'Pump motor rebuild','Chlorinator install'];
  prices int[] := array[189500, 78500, 92000, 385000, 65000, 985000, 78000, 45000,
                        235000, 32500, 18500, 28900, 445000, 24500, 68000, 39500];
begin
  insert into public.quotes (
    id, company_id, customer_id, property_id, subject, status,
    subtotal_cents, tax_cents, amount_total, tax_rate, deposit_required_cents, deposit_paid_cents,
    valid_until, sent_at, viewed_at, approved_at, declined_at, decline_reason, converted_at,
    notes, created_at, updated_at
  )
  select
    seed_volume.id('quote:' || n),
    v_company, c.id,
    (select p.id from public.properties p where p.customer_id = c.id order by p.property_code limit 1),
    t.subject, t.status::quote_status,
    t.sub, t.tax, t.sub + t.tax, 7.0,
    case when t.status in ('approved','converted') then round((t.sub + t.tax) * 0.30)::int else 0 end,
    case when t.status = 'converted' then round((t.sub + t.tax) * 0.30)::int else 0 end,
    t.d + interval '30 days',
    case when t.status <> 'draft' then t.d + time '10:05' end,
    case when t.status in ('viewed','approved','declined','expired','converted') then t.d + interval '1 day' end,
    case when t.status in ('approved','converted') then t.d + interval '3 days' end,
    case when t.status = 'declined' then t.d + interval '4 days' end,
    case when t.status = 'declined' then seed_volume.pick(array['Going with another company','Too expensive right now','Selling the house','Decided to wait until next season'], 'q' || n || ':dr') end,
    case when t.status = 'converted' then t.d + interval '5 days' end,
    null, t.d + time '09:30', t.d + time '09:30'
  from generate_series(p_from, p_to) n
  join public.customers c on c.id = seed_volume.id('cust:' || n) and c.company_id = v_company
  cross join lateral (
    select
      (current_date - ((seed_volume.h('q' || n || ':d') % 150))::int) as d,
      case
        when (seed_volume.h('q' || n || ':st') % 100) < 12 then 'draft'
        when (seed_volume.h('q' || n || ':st') % 100) < 32 then 'sent'
        when (seed_volume.h('q' || n || ':st') % 100) < 48 then 'viewed'
        when (seed_volume.h('q' || n || ':st') % 100) < 66 then 'approved'
        when (seed_volume.h('q' || n || ':st') % 100) < 80 then 'declined'
        when (seed_volume.h('q' || n || ':st') % 100) < 90 then 'expired'
        else 'converted' end as status,
      seed_volume.pick(items, 'q' || n || ':1') as subject,
      q.sub as sub,
      round(q.sub * 0.07)::int as tax
    from (
      select sum(prices[1 + (seed_volume.h('q' || n || ':' || i) % array_length(prices,1))])::int as sub
      from generate_series(1, 1 + (seed_volume.h('q' || n || ':cnt') % 3)) i
    ) q
  ) t
  where (seed_volume.h('c' || n || ':quote') % 100) < 15
  on conflict (id) do nothing;
  get diagnostics v_q = row_count;

  insert into public.quote_line_items (id, company_id, quote_id, description, quantity, unit_price_cents, unit_amount, amount, taxable, sort_order)
  select
    seed_volume.id('qli:' || n || ':' || i),
    v_company, q.id,
    items[1 + (seed_volume.h('q' || n || ':' || i) % array_length(items,1))],
    1,
    prices[1 + (seed_volume.h('q' || n || ':' || i) % array_length(prices,1))],
    prices[1 + (seed_volume.h('q' || n || ':' || i) % array_length(prices,1))],
    prices[1 + (seed_volume.h('q' || n || ':' || i) % array_length(prices,1))],
    true, i
  from generate_series(p_from, p_to) n
  join public.quotes q on q.id = seed_volume.id('quote:' || n) and q.company_id = v_company
  cross join lateral generate_series(1, 1 + (seed_volume.h('q' || n || ':cnt') % 3)) i
  on conflict (id) do nothing;
  get diagnostics v_l = row_count;

  return v_q + v_l;
end $$;

-- ---------------------------------------------------------------------------
-- Jobs, at every stage of the board. Roughly a third come off an approved or
-- converted quote, which is how they actually arrive.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_jobs(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_tech uuid; v_rows int;
  titles text[] := array['Pump replacement','Filter clean and O-ring service','Salt cell swap','Green-to-clean treatment',
                         'Heater diagnostic','Light replacement','Leak detection','Acid wash','Automation setup',
                         'Motor rebuild','Cartridge replacement','Tile cleaning','Drain and refill','Valve rebuild'];
  jtypes text[] := array['repair','install','one-time clean','filter clean','green-to-clean','diagnostic'];
begin
  select id into v_tech from public.profiles where company_id = v_company and role = 'tech' order by created_at limit 1;

  insert into public.jobs (
    id, company_id, customer_id, property_id, quote_id, work_order_id, title, description,
    status, priority, scheduled_date, scheduled_time, completed_at,
    estimated_cost_cents, actual_cost_cents, job_type, assigned_agent_id, created_at, updated_at
  )
  select
    seed_volume.id('job:' || n),
    v_company, c.id,
    (select p.id from public.properties p where p.customer_id = c.id order by p.property_code limit 1),
    (select q.id from public.quotes q where q.id = seed_volume.id('quote:' || n) and q.status in ('approved','converted')),
    (select w.id from public.work_orders w where w.id = seed_volume.id('wo:' || n || ':1') and w.status = 'converted'),
    seed_volume.pick(titles, 'j' || n || ':t'),
    'Scheduled from the request queue. Parts on the truck.',
    t.status::job_status,
    (case when (seed_volume.h('j' || n || ':pr') % 100) < 10 then 'high'
          when (seed_volume.h('j' || n || ':pr') % 100) < 92 then 'normal'
          else 'low' end)::job_priority,
    case when t.status <> 'unscheduled' then t.d end,
    case when t.status <> 'unscheduled' then seed_volume.pick(array['08:00','09:30','11:00','13:00','14:30'], 'j' || n || ':tm') end,
    case when t.status in ('complete','invoiced') then t.d + time '15:20' end,
    t.est,
    case when t.status in ('complete','invoiced') then t.est + ((seed_volume.h('j' || n || ':var') % 9) - 4) * 500 else 0 end,
    seed_volume.pick(jtypes, 'j' || n || ':jt'),
    case when t.status <> 'unscheduled' and (seed_volume.h('j' || n || ':ag') % 100) < 80 then v_tech end,
    t.d - interval '2 days', t.d - interval '2 days'
  from generate_series(p_from, p_to) n
  join public.customers c on c.id = seed_volume.id('cust:' || n) and c.company_id = v_company
  cross join lateral (
    select
      (current_date + ((seed_volume.h('j' || n || ':d') % 70) - 50)::int) as d,
      12000 + (seed_volume.h('j' || n || ':est') % 60) * 2500 as est,
      case
        when (seed_volume.h('j' || n || ':st') % 100) < 12 then 'unscheduled'
        when (seed_volume.h('j' || n || ':st') % 100) < 34 then 'scheduled'
        when (seed_volume.h('j' || n || ':st') % 100) < 44 then 'in_progress'
        when (seed_volume.h('j' || n || ':st') % 100) < 70 then 'complete'
        when (seed_volume.h('j' || n || ':st') % 100) < 94 then 'invoiced'
        else 'cancelled' end as status
  ) t
  where c.status <> 'lead'
    and (seed_volume.h('c' || n || ':job') % 100) < 22
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------
-- Invoices, their lines, and the payments against them.
--
-- amount_due is the GRAND TOTAL in cents (subtotal + tax) and amount_paid is
-- what has landed against it -- the app reads the balance as the difference, so
-- a "partial" has to be a real part-payment, not a flag. Overdue is not a
-- status either: it is a sent/partial invoice whose due_date is behind us.
-- ---------------------------------------------------------------------------
create or replace function seed_volume.gen_invoices(p_from int, p_to int) returns int
language plpgsql as $$
declare
  v_company uuid := seed_volume.target();
  v_i int; v_l int; v_p int;
  months text[] := array['January','February','March','April','May','June','July','August','September','October','November','December'];
begin
  insert into public.invoices (
    id, company_id, customer_id, property_id, status, issued_at, due_date,
    subtotal_cents, tax_cents, amount_due, amount_paid, description, currency,
    sent_at, paid_at, voided_at, void_reason, written_off_at, write_off_reason,
    created_at, updated_at
  )
  select
    seed_volume.id('inv:' || n || ':' || w.i),
    v_company, c.id,
    (select p.id from public.properties p where p.customer_id = c.id order by p.property_code limit 1),
    t.status::invoice_status,
    t.issued,
    t.issued + t.terms,
    t.sub, t.tax, t.sub + t.tax,
    case t.status
      when 'paid'                then t.sub + t.tax
      when 'refunded'            then t.sub + t.tax
      when 'partially_refunded'  then t.sub + t.tax
      when 'partial'             then round((t.sub + t.tax) * 0.45)::int
      else 0 end,
    t.descr, 'usd',
    case when t.status <> 'draft' then t.issued + time '07:10' end,
    case when t.status in ('paid','refunded','partially_refunded') then t.issued + ((2 + (seed_volume.h('i' || n || w.i || ':pd') % 20)) || ' days')::interval end,
    case when t.status = 'void' then t.issued + interval '6 days' end,
    case when t.status = 'void' then 'Billed to the wrong property' end,
    case when t.status = 'bad_debt' then t.issued + interval '95 days' end,
    case when t.status = 'bad_debt' then 'Customer unreachable, sent to write-off' end,
    t.issued + time '07:00', t.issued + time '07:00'
  from generate_series(p_from, p_to) n
  join public.customers c on c.id = seed_volume.id('cust:' || n) and c.company_id = v_company
  cross join lateral (select i from generate_series(1, 2) i) w
  cross join lateral (
    select case
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 520 then 'paid'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 700 then 'sent'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 760 then 'partial'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 850 then 'draft'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 880 then 'void'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 900 then 'bad_debt'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 930 then 'refunded'
      when (seed_volume.h('i' || n || w.i || ':st') % 1000) < 950 then 'partially_refunded'
      else 'paid' end as status
  ) st0
  cross join lateral (
    select
      st0.status as status,
      -- An invoice's age has to fit its state. If every invoice is dated across
      -- the same 200 days then every "sent" one is also overdue, and the
      -- receivables figures the dashboard prints are fiction. Drafts and
      -- freshly sent invoices are days old; the overdue slice is months old.
      (current_date - (case st0.status
          when 'draft'   then (seed_volume.h('i' || n || w.i || ':d') % 12)
          when 'partial' then 20 + (seed_volume.h('i' || n || w.i || ':d') % 40)
          when 'sent'    then case when (seed_volume.h('i' || n || w.i || ':od') % 100) < 45
                                   then (seed_volume.h('i' || n || w.i || ':d') % 9)
                                   else 35 + (seed_volume.h('i' || n || w.i || ':d') % 120) end
          else (seed_volume.h('i' || n || w.i || ':d') % 210) end)::int) as issued,
      ((10 + (seed_volume.h('i' || n || w.i || ':tm') % 3) * 5) || ' days')::interval as terms,
      s.sub as sub,
      round(s.sub * 0.07)::int as tax,
      s.descr as descr
    from (
      select
        case when (seed_volume.h('i' || n || w.i || ':kind') % 100) < 72
             then coalesce((select sa.rate_cents from public.service_agreements sa
                            join public.properties p2 on p2.id = sa.property_id
                            where p2.customer_id = c.id order by p2.property_code limit 1), 14500)
             else 18000 + (seed_volume.h('i' || n || w.i || ':amt') % 40) * 2500 end as sub,
        case when (seed_volume.h('i' || n || w.i || ':kind') % 100) < 72
             then months[1 + (seed_volume.h('i' || n || w.i || ':mo') % 12)] || ' pool service'
             else 'Repair -- ' || seed_volume.pick(array['pump replacement','filter service','salt cell','heater repair','light replacement'], 'i' || n || w.i || ':rp') end as descr
    ) s
  ) t
  where c.status <> 'lead'
    and ((w.i = 1 and (seed_volume.h('c' || n || ':inv1') % 100) < 55)
      or (w.i = 2 and (seed_volume.h('c' || n || ':inv2') % 100) < 25))
  on conflict (id) do nothing;
  get diagnostics v_i = row_count;

  insert into public.invoice_line_items (id, company_id, invoice_id, description, quantity, unit_price_cents, unit_amount, amount, taxable, sort_order)
  select
    seed_volume.id('ili:' || inv.id),
    v_company, inv.id, inv.description, 1, inv.subtotal_cents, inv.subtotal_cents, inv.subtotal_cents, true, 1
  from generate_series(p_from, p_to) n
  cross join lateral (select i from generate_series(1, 2) i) w
  join public.invoices inv on inv.id = seed_volume.id('inv:' || n || ':' || w.i) and inv.company_id = v_company
  on conflict (id) do nothing;
  get diagnostics v_l = row_count;

  -- Payments only exist where money actually moved. amount_cents has a > 0
  -- check, so a zero-balance invoice must not produce a row.
  insert into public.payments (
    id, company_id, invoice_id, customer_id, amount_cents, fee_cents, net_cents, refunded_cents,
    method, status, received_at, notes, created_at
  )
  select
    seed_volume.id('pay:' || inv.id),
    v_company, inv.id, inv.customer_id,
    inv.amount_paid,
    f.fee,
    inv.amount_paid - f.fee,
    case inv.status when 'refunded' then inv.amount_paid
                    when 'partially_refunded' then round(inv.amount_paid * 0.40)::int
                    else 0 end,
    f.method::payment_method,
    (case inv.status when 'refunded' then 'refunded'
                     when 'partially_refunded' then 'partially_refunded'
                     else 'succeeded' end)::payment_status,
    coalesce(inv.paid_at, inv.issued_at + interval '4 days'),
    null,
    coalesce(inv.paid_at, inv.issued_at + interval '4 days')
  from generate_series(p_from, p_to) n
  cross join lateral (select i from generate_series(1, 2) i) w
  join public.invoices inv on inv.id = seed_volume.id('inv:' || n || ':' || w.i) and inv.company_id = v_company
  cross join lateral (
    select m.method,
           case when m.method = 'card' then round(inv.amount_paid * 0.029)::int + 30
                when m.method = 'ach'  then least(round(inv.amount_paid * 0.008)::int, 500)
                else 0 end as fee
    from (select case
            when (seed_volume.h('pay' || inv.id::text || ':m') % 100) < 58 then 'card'
            when (seed_volume.h('pay' || inv.id::text || ':m') % 100) < 78 then 'ach'
            when (seed_volume.h('pay' || inv.id::text || ':m') % 100) < 92 then 'check'
            else 'cash' end as method) m
  ) f
  where inv.amount_paid > 0
  on conflict (id) do nothing;
  get diagnostics v_p = row_count;

  return v_i + v_l + v_p;
end $$;

-- ============================================================================
-- What this produced on the QA tenant, 2026-08-26 (recorded so a later run can
-- be compared against it -- the generators are deterministic, so the same
-- ranges give the same rows; only the date-relative fields move):
--
--   customers            1500 seeded (1503 in tenant)   1293 active / 154 lead / 56 archived
--                                                       186 commercial / 1314 residential
--   properties           1479 seeded (1483 in tenant)
--   bodies_of_water      1484 pool + 191 spa + 36 water feature = 1711
--                        pool_type: 1415 residential, 184 commercial, 112 NULL ("Please select")
--   service_agreements   1190
--   route_assignments    1469 rows over 1190 properties -- 91 x 2/wk, 53 x 3/wk,
--                        26 x 4/wk are the multi-row ones
--   visits               6555 over current_date-21 .. +13
--                        3462 completed / 2650 scheduled / 226 skipped / 167 cancelled / 50 in progress
--   work_orders           287 across all six statuses
--   quotes                240 (+483 lines) across all seven statuses
--   jobs                  298 across all six statuses
--   invoices             1089 (+1088 lines): 594 paid, 196 sent, 105 draft, 73 partial,
--                        38 void, 34 refunded, 27 bad debt, 22 partially refunded.
--                        177 of them are genuinely past due, $60.5k of the $172k AR.
--   payments              722
--
-- Measured after seeding, server-side, as the owner with RLS on: the Customers
-- screen's own query (it fetches EVERY customer, 1000 at a time, with the
-- locations embed) costs ~370 ms for the first page of 1000 and ~540 ms for the
-- remaining 503, about 910 KB of JSON over two sequential round-trips. Today's
-- route board (259 stops) comes back in single-digit milliseconds. The list is
-- the slow one because locations is a compat view with three LATERAL joins per
-- property, and the page asks for all of them.
-- ============================================================================
