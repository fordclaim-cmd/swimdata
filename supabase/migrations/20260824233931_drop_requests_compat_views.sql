-- Retire the transitional compat views from the work_orders rename.
--
-- They existed to keep the PREVIOUS frontend build working between the schema
-- rename and the Vercel deploy. That window has closed: API logs show the live
-- site hitting /rest/v1/work_orders exclusively (16 requests in the latest
-- window, zero on /rest/v1/requests, where the two prior windows were the
-- reverse).
--
-- Dropped rather than left in place on purpose. A compat view that answers
-- forever is how a codebase ends up with two names for one table again -- new
-- code written against `requests` would work fine and nobody would notice until
-- the next person greps for the wrong word. This project already carries
-- `locations`, `location_photos`, `user_roles` and `chemical_readings` for
-- exactly that reason; this one does not need to join them.
--
-- No data is touched: both are views over work_orders / work_order_comments.
-- To restore, re-run the two CREATE VIEW statements from
-- 20260824110000_rename_requests_to_work_orders.sql.
drop view if exists public.request_comments;
drop view if exists public.requests;
