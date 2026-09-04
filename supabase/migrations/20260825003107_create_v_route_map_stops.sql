-- v_route_map_stops: one day's work for a technician, from all three sources.
--
-- RouteMap.tsx has queried this view since it was written and IT DID NOT EXIST.
-- The failure was silent, not loud: the query errored, `if (res?.error)` fell
-- back to the offline cache, and an empty cache returned []. So the Route Map
-- has always shown an empty map, indistinguishable from "no stops today".
--
-- A technician's day is the UNION of three tables -- visits (recurring service),
-- jobs (one-off work) and work_orders (customer requests) -- and every screen
-- re-implements that union client-side (mapJobsToVisits and friends). This view
-- is the single server-side definition of "a stop", which is also the contract a
-- native client needs: one query instead of three plus a merge each client gets
-- subtly differently.
--
-- Three things the union has to reconcile:
--   * the agent column is named differently in each table
--     (visits.agent_id, jobs.assigned_agent_id, work_orders.assigned_to)
--   * visits have no customer_id -- the customer is reached through the property
--   * jobs and work_orders may have no property at all, in which case the
--     customer's own address is the stop location, and work_orders may override
--     it with free text
--
-- security_invoker so the caller's RLS applies. Without it this view would run
-- as owner and hand every tenant's route to anyone who asked.
create or replace view public.v_route_map_stops
with (security_invoker = on) as

select
  v.id,
  'visit'::text                       as kind,
  v.company_id,
  v.agent_id,
  v.scheduled_date,
  v.scheduled_time,
  v.status::text                      as status,
  coalesce(v.route_order, 9999)       as route_order,
  v.notes                             as description,
  p.id                                as location_id,
  nullif(trim(coalesce(p.nickname, '')), '')                as location_name,
  nullif(trim(coalesce(p.line1, '') || ' ' || coalesce(p.line2, '')), '') as location_address,
  p.city                              as location_city,
  p.state                             as location_state,
  p.postal_code                       as location_zip,
  p.latitude                          as location_lat,
  p.longitude                         as location_lng,
  coalesce(nullif(c.business_name, ''), c.name)             as customer_name
from public.visits v
left join public.properties p on p.id = v.property_id and p.company_id = v.company_id
left join public.customers  c on c.id = p.customer_id  and c.company_id = v.company_id

union all

select
  j.id,
  'job'::text,
  j.company_id,
  j.assigned_agent_id,
  j.scheduled_date,
  j.scheduled_time,
  j.status::text,
  coalesce(j.route_order, 9999),
  coalesce(nullif(j.title, ''), j.description),
  p.id,
  coalesce(nullif(trim(coalesce(p.nickname, '')), ''), nullif(j.title, '')),
  coalesce(
    nullif(trim(coalesce(p.line1, '') || ' ' || coalesce(p.line2, '')), ''),
    nullif(c.address, '')
  ),
  coalesce(p.city, c.city),
  coalesce(p.state, c.state),
  coalesce(p.postal_code, c.zip),
  p.latitude,
  p.longitude,
  coalesce(nullif(c.business_name, ''), c.name)
from public.jobs j
left join public.properties p on p.id = j.property_id  and p.company_id = j.company_id
left join public.customers  c on c.id = j.customer_id  and c.company_id = j.company_id

union all

select
  w.id,
  'work_order'::text,
  w.company_id,
  w.assigned_to,
  w.scheduled_date,
  w.scheduled_time,
  w.status::text,
  coalesce(w.route_order, 9999),
  coalesce(nullif(w.title, ''), w.description),
  p.id,
  coalesce(nullif(trim(coalesce(p.nickname, '')), ''), nullif(w.title, '')),
  -- location_override wins: it exists precisely for a stop that is not at the
  -- customer's registered address.
  coalesce(
    nullif(w.location_override, ''),
    nullif(trim(coalesce(p.line1, '') || ' ' || coalesce(p.line2, '')), ''),
    nullif(c.address, '')
  ),
  coalesce(p.city, c.city),
  coalesce(p.state, c.state),
  coalesce(p.postal_code, c.zip),
  p.latitude,
  p.longitude,
  coalesce(nullif(c.business_name, ''), c.name)
from public.work_orders w
left join public.properties p on p.id = w.property_id  and p.company_id = w.company_id
left join public.customers  c on c.id = w.customer_id  and c.company_id = w.company_id;

grant select on public.v_route_map_stops to authenticated;

comment on view public.v_route_map_stops is
  'One row per scheduled stop, unioned from visits, jobs and work_orders. The server-side definition of "a stop" -- clients should read this rather than merging the three tables themselves.';
