-- work_orders.location_override holds a manual address for a work order at a
-- place not on file yet: { name, address, city, state, zip }.
--
-- It was typed `text` while both writers send an object and all six readers do
-- `location_override?.address`. The write therefore never landed, and the
-- feature has never worked. Evidence: the column is null on all 6 work orders
-- across every tenant, so nothing was ever stored -- this is not an accident of
-- one dataset.
--
-- v_route_map_stops reads the column, so it has to be dropped and rebuilt around
-- the type change. Rebuilt verbatim apart from that one expression.

drop view if exists public.v_route_map_stops;

alter table public.work_orders
  alter column location_override type jsonb
  using case
         when location_override is null or btrim(location_override) = '' then null
         when btrim(location_override) like '{%' then location_override::jsonb
         -- A bare string could only ever have meant the address line.
         else jsonb_build_object('address', location_override)
       end;

comment on column public.work_orders.location_override is
  'Manual address for a work order whose property is not on file: { name, address, city, state, zip }. jsonb, not text -- the app has always written and read it as an object.';

create view public.v_route_map_stops as
 select v.id,
    'visit'::text as kind,
    v.company_id,
    v.agent_id,
    v.scheduled_date,
    v.scheduled_time,
    v.status::text as status,
    coalesce(v.route_order, 9999) as route_order,
    v.notes as description,
    p.id as location_id,
    nullif(trim(both from coalesce(p.nickname, ''::text)), ''::text) as location_name,
    nullif(trim(both from (coalesce(p.line1, ''::text) || ' '::text) || coalesce(p.line2, ''::text)), ''::text) as location_address,
    p.city as location_city,
    p.state as location_state,
    p.postal_code as location_zip,
    p.latitude as location_lat,
    p.longitude as location_lng,
    coalesce(nullif(c.business_name, ''::text), c.name) as customer_name
   from visits v
     left join properties p on p.id = v.property_id and p.company_id = v.company_id
     left join customers c on c.id = p.customer_id and c.company_id = v.company_id
union all
 select j.id,
    'job'::text as kind,
    j.company_id,
    j.assigned_agent_id as agent_id,
    j.scheduled_date,
    j.scheduled_time,
    j.status::text as status,
    coalesce(j.route_order, 9999) as route_order,
    coalesce(nullif(j.title, ''::text), j.description) as description,
    p.id as location_id,
    coalesce(nullif(trim(both from coalesce(p.nickname, ''::text)), ''::text), nullif(j.title, ''::text)) as location_name,
    coalesce(nullif(trim(both from (coalesce(p.line1, ''::text) || ' '::text) || coalesce(p.line2, ''::text)), ''::text), nullif(c.address, ''::text)) as location_address,
    coalesce(p.city, c.city) as location_city,
    coalesce(p.state, c.state) as location_state,
    coalesce(p.postal_code, c.zip) as location_zip,
    p.latitude as location_lat,
    p.longitude as location_lng,
    coalesce(nullif(c.business_name, ''::text), c.name) as customer_name
   from jobs j
     left join properties p on p.id = j.property_id and p.company_id = j.company_id
     left join customers c on c.id = j.customer_id and c.company_id = j.company_id
union all
 select w.id,
    'work_order'::text as kind,
    w.company_id,
    w.assigned_to as agent_id,
    w.scheduled_date,
    w.scheduled_time,
    w.status::text as status,
    coalesce(w.route_order, 9999) as route_order,
    coalesce(nullif(w.title, ''::text), w.description) as description,
    p.id as location_id,
    coalesce(nullif(trim(both from coalesce(p.nickname, ''::text)), ''::text), nullif(w.title, ''::text)) as location_name,
    -- The only changed expression: pull the address out of the jsonb object
    -- rather than using the whole column as a text address.
    coalesce(nullif(w.location_override ->> 'address', ''::text),
             nullif(trim(both from (coalesce(p.line1, ''::text) || ' '::text) || coalesce(p.line2, ''::text)), ''::text),
             nullif(c.address, ''::text)) as location_address,
    coalesce(p.city, c.city) as location_city,
    coalesce(p.state, c.state) as location_state,
    coalesce(p.postal_code, c.zip) as location_zip,
    p.latitude as location_lat,
    p.longitude as location_lng,
    coalesce(nullif(c.business_name, ''::text), c.name) as customer_name
   from work_orders w
     left join properties p on p.id = w.property_id and p.company_id = w.company_id
     left join customers c on c.id = w.customer_id and c.company_id = w.company_id;

-- Restore the settings the view had before the rebuild. security_invoker keeps
-- RLS evaluating as the caller rather than the view owner.
alter view public.v_route_map_stops set (security_invoker = on);
grant select on public.v_route_map_stops to authenticated, anon, service_role;
