-- public.jobs is soft-deleted through jobs.deleted_at, but v_route_map_stops
-- unioned public.jobs with no predicate on it. src/pages/RouteMap.tsx reads this
-- view, so a job the operator moved to the trash stayed a pin on the map and a
-- draggable stop in the route order.
--
-- Only the jobs branch changes: `where j.deleted_at is null`. Every other
-- expression, join and alias is carried over byte for byte from
-- 20260825163034_work_orders_location_override_to_jsonb.sql.
--
-- The other two unioned sources were checked rather than assumed: public.visits
-- and public.work_orders have no soft-delete column at all (no deleted_at,
-- archived_at, is_deleted or equivalent), so there is nothing to fence on them
-- and adding one would be inventing a concept the tables do not have.
-- public.properties likewise has none. public.customers does have archived_at,
-- but it is only a display-name join here, never a union source -- filtering on
-- it would drop live stops for archived customers, which is a different
-- decision and not this migration's.
--
-- create or replace (rather than drop + create) keeps the view's existing
-- security_invoker = on setting and its grants in place; the column list is
-- unchanged, which is what replace requires.

create or replace view public.v_route_map_stops as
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
   -- The only change in this migration: a trashed job is not a stop.
   where j.deleted_at is null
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

comment on view public.v_route_map_stops is
  'Route map stops: visits, jobs and work orders unioned into one shape. Soft-deleted jobs (jobs.deleted_at is not null) are excluded; visits and work_orders have no soft-delete column.';
