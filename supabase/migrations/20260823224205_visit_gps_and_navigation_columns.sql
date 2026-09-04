-- ============================================================================
-- visits: the GPS check-in and navigation columns the app has always written
--
-- WHY
-- ---
-- `VisitDetail.performAction("check_in")` writes `gps_verified`, `gps_lat`,
-- `gps_lng`, `gps_distance_meters` and `gps_checked_at` alongside `started_at`.
-- None of those columns existed, so PostgREST rejected the whole UPDATE with
-- 42703 ("Could not find the 'gps_verified' column of 'visits' in the schema
-- cache") and the check-in never persisted — `status` stayed `scheduled` and
-- `started_at` stayed NULL. The UI flips optimistically before persisting, so
-- a technician saw a start time and a running duration for a stop the database
-- had no record of. That is the whole point of the screen, silently broken.
--
-- The same gap took out two read paths:
--   * `RouteGpsTab` selects gps_verified / gps_distance_meters / gps_checked_at
--     for the Route GPS report — every request 400'd.
--   * `TodaysOperationsPanel` and `week-route-prefetch` select `navigated_at`.
--
-- `src/lib/visit-start.ts` documents `navigated_at` as "nowhere to persist this
-- yet … so that persistence can be restored once the column exists". This is
-- that column.
--
-- All additive and nullable: no backfill, no data movement, and every existing
-- row keeps working. Reversible with a DROP COLUMN.
-- ============================================================================

alter table public.visits
  add column if not exists navigated_at         timestamptz,
  add column if not exists gps_verified         boolean,
  add column if not exists gps_lat              numeric,
  add column if not exists gps_lng              numeric,
  add column if not exists gps_distance_meters  integer,
  add column if not exists gps_checked_at       timestamptz;

comment on column public.visits.navigated_at is
  'When the tech first tapped Navigate for this stop. Day start is derived from this, falling back to started_at.';
comment on column public.visits.gps_verified is
  'TRUE = tech was within range of the property at check-in, FALSE = out of range, NULL = no GPS fix. Reporting only; never blocks a check-in.';
comment on column public.visits.gps_distance_meters is
  'Metres between the tech and the property at check-in.';

-- The Route GPS report filters checked-in visits by verification state.
create index if not exists visits_gps_checked_idx
  on public.visits (company_id, gps_checked_at)
  where gps_checked_at is not null;
