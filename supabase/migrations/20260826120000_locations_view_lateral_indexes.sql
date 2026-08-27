-- Indexes for the three LATERAL joins inside the public.locations view.
--
-- MEASURED before/after on a 1420-pool tenant, same query, EXPLAIN (ANALYZE, BUFFERS):
--   execution 577ms -> 20.6ms   shared buffers 144530 -> 12398
--
-- public.locations is a compat view over properties, and for each property it
-- picks one body of water, one active route assignment and one active service
-- agreement through correlated LATERAL subqueries. Every read of `locations`
-- therefore runs three subqueries PER ROW, and `locations` is the most-queried
-- relation in the app. That made this the project's single largest source of
-- database load.
--
-- The bodies_of_water lateral was the worst of the three: the only property
-- index was
--     bow_property_idx (company_id, property_id) WHERE active
-- which the lateral cannot use for two independent reasons — it is PARTIAL on
-- `active` and the lateral has no active filter, and it LEADS with company_id
-- while the lateral correlates only on property_id. So the planner fell back to
-- a sequential scan of the whole table, once per property: 1420 loops, each
-- discarding 2000 rows, 92235 of the query's 144530 buffers.
--
-- Each index below matches its lateral's correlation column followed by its
-- ORDER BY, so the LIMIT 1 is answered by walking one index entry instead of
-- sorting every matching row.
--
-- Note the deliberate asymmetry: the bodies_of_water index is NOT partial,
-- because that lateral genuinely has no active filter (unlike the has_spa
-- subquery beside it, which does). Making it partial would recreate the exact
-- bug being fixed here.

create index if not exists bow_property_pick_idx
  on public.bodies_of_water (property_id, ((kind <> 'pool'::body_kind)), created_at, id);

create index if not exists assignments_property_pick_idx
  on public.route_assignments (property_id, created_at, id)
  where active;

create index if not exists agreements_property_pick_idx
  on public.service_agreements (property_id, created_at, id)
  where status = 'active';
