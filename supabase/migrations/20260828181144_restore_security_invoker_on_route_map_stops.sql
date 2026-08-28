-- Caught immediately after 20260828181012 and recorded here rather than hidden:
-- `create or replace view` does NOT preserve the view's reloptions. It resets
-- them to whatever the statement's WITH clause says, and a statement with no
-- WITH clause resets them to none. Verified on this database: before the
-- replace, pg_class.reloptions for public.v_route_map_stops was
-- {security_invoker=on}; immediately after, it was NULL.
--
-- That matters a great deal here. Without security_invoker, the view executes
-- with the privileges of its owner, so the RLS policies on jobs, visits,
-- work_orders, properties and customers are evaluated as the owner instead of
-- as the caller -- a cross-tenant read on a view that every route map loads.
-- Grants were not affected (all 19 rows survived); only reloptions were.
--
-- Restoring it. Any future edit to this view must re-assert this line.

alter view public.v_route_map_stops set (security_invoker = on);
