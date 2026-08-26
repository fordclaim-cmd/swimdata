-- One pool, one date, one route visit.
--
-- This rule was never written down anywhere. The only protection was
--   visits_assignment_date_uk (company_id, route_assignment_id, scheduled_date)
--     WHERE route_assignment_id IS NOT NULL
-- which is keyed on the ASSIGNMENT, so two visits for the same pool on the same
-- day collided freely whenever they hung off different assignments — or off no
-- assignment at all, since the index does not see NULL-linked rows.
--
-- A bug bash reproduced four separate paths through that gap, every one with
-- live rows and none of them needing a race:
--   * move_route_day(_mode=>'once') moves a visit's date but leaves the
--     assignment's day_of_week alone, vacating its cadence slot — so the next
--     materializer run refills the original date and the stop now exists twice.
--   * the same 'once' move across two technicians, because every dedup guard in
--     that branch is scoped by agent_id.
--   * Schedule -> Add Visit double-clicked: two identical rows, both with
--     route_assignment_id NULL, invisible to the old index.
--   * a manually added visit is invisible to the nightly cron, which then adds
--     its own for the same pool and date.
--
-- Fixing those call sites is necessary but not sufficient: the next one to get
-- it wrong would corrupt a real crew's schedule just as quietly. This is the
-- backstop that makes it structurally impossible.
--
-- Scope, deliberately narrow:
--   * cancelled visits are excluded — a cancelled stop and its replacement on
--     the same day is legitimate.
--   * job-linked visits are excluded — a one-off repair job can genuinely fall
--     on the same day as the routine route stop; they are different work.
-- Verified before creating: zero rows in ANY tenant violate this today.
--
-- These functions run inside a transaction, so a violation now aborts the whole
-- RPC and rolls back rather than half-completing a move.
create unique index if not exists visits_one_live_per_property_date
  on public.visits (company_id, property_id, scheduled_date)
  where status <> 'cancelled' and job_id is null;

comment on index public.visits_one_live_per_property_date is
  'One live route visit per pool per date. Excludes cancelled visits and job-linked visits, which may legitimately coincide with a route stop.';
