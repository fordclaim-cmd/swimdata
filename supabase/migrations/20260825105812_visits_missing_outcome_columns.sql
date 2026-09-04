-- Four columns the application has always read and written, which were never
-- created. Same root cause as the missing stored procedures, the visit-photos
-- bucket and v_route_map_stops: the rebuild brought the schema and not the rest.
--
-- The damage was silent and wide:
--   * RouteDashboard's ROUTE_VISIT_SELECT and week-route-prefetch both name all
--     four, so EVERY visit query on the route board 400'd and the board simply
--     rendered nothing. Combined with the all-technicians defect fixed earlier,
--     the route dashboard was broken twice over.
--   * VisitDetail WRITES skip_reason when a tech skips a stop, so "skip with a
--     reason" has never once persisted -- the office could not see why a pool
--     was missed, which is the entire point of the feature.
--
-- Types chosen to match how the code already uses them: free text for the two
-- reasons, a boolean confirmation flag, and an auth.users reference for created_by
-- consistent with every other created_by in this schema.
alter table public.visits
  add column if not exists skip_reason        text,
  add column if not exists missed_reason      text,
  add column if not exists no_photo_confirmed boolean not null default false,
  add column if not exists created_by         uuid references auth.users(id) on delete set null;

comment on column public.visits.skip_reason is
  'Why a technician skipped this stop. Set alongside status = skipped.';
comment on column public.visits.missed_reason is
  'Why a stop was missed rather than deliberately skipped (used by missed-visit alerting).';
comment on column public.visits.no_photo_confirmed is
  'Technician explicitly confirmed there was nothing to photograph, distinguishing that from simply not uploading.';

-- The route board filters skipped stops constantly; this keeps that cheap and
-- is highly selective since most visits are never skipped.
create index if not exists visits_skipped_idx
  on public.visits (company_id, scheduled_date)
  where skip_reason is not null;;
