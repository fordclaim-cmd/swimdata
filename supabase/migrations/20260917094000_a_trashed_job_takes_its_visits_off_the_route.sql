-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
-- The app works before and after: the client changes that ship with it
-- (My Routes hides cancelled visits; Jobs explains one Delete Forever refusal)
-- are harmless without it.
--
-- ============================================================================
-- A TRASHED JOB TAKES ITS VISITS OFF THE ROUTE
--
-- WHAT WAS WRONG
--   JB-09. Trashing a job sets only jobs.deleted_at, from the job page
--   (JobCreate), the Jobs list's bulk action, or a plain REST PATCH. Nothing
--   reached the job's visits: public.jobs had no trigger that touched them.
--   They stayed scheduled, and My Routes, which reads a technician's visits by
--   agent and date with no look at the job (online and in its offline copy),
--   kept them on the tech's day, as did the visits branch of
--   v_route_map_stops and about fifteen other visit readers. Restore cleared
--   only deleted_at. Delete Forever deleted only the job and left its visits
--   pointing at a job id that no longer existed: visits.job_id has had no
--   foreign key since baseline_09 dropped `references jobs(id) on delete set
--   null`, so a visit could also be linked to a job that never existed
--   (XC-21).
--
-- THE FIX
--   One rule in the database rather than a fence on every reader, so the UI,
--   REST and offline writers all get it (the same argument as 20260828120405):
--   1. Trashing a job cancels its visits that are still 'scheduled' and tags
--      skip_reason with '[job-trash] ', the idiom move_route_day already uses
--      with '[route-move] ' for rows it parks.
--   2. Restoring the job puts back exactly the rows carrying that tag, and
--      strips it.
--   3. Deleting a job cancels its scheduled visits first (BEFORE DELETE).
--   4. visits (company_id, job_id) references jobs (company_id, id) again,
--      ON DELETE SET NULL (job_id), so a deleted job unlinks its visits and a
--      visit can no longer name a job that does not exist, or another
--      company's.
--   5. When this is applied, the scheduled visits of jobs already in the
--      trash are cancelled and tagged the same way, since the trigger alone
--      would never reach them.
--
-- DECISIONS RECORDED
--   SECURITY DEFINER. visits RLS is FORCEd and role_fence_update lets a
--   technician update only their own or unassigned visits, while the jobs
--   fence lets a technician trash any job. With invoker rights the cancel
--   would silently skip every other technician's visit for that job. The
--   owner (postgres) has BYPASSRLS. EXECUTE is revoked from the app roles; a
--   trigger function needs no EXECUTE grant to fire.
--
--   BEFORE DELETE, so the cancel runs while visits.job_id still names the job;
--   the foreign key's SET NULL runs after the row is gone.
--
--   Only 'scheduled' visits are cancelled. An in_progress visit is a
--   technician on site, and completed or skipped visits are history.
--
--   Restore touches only rows carrying the tag, so a visit someone cancelled
--   by hand is never brought back. A restored visit whose date has passed
--   comes back scheduled and shows as missed, which is true.
--
--   ON DELETE SET NULL, not CASCADE. Cascade would delete a completed visit's
--   readings, dosages, photo rows and checklist results with the job. The
--   price: job-linked visits are exempt from visits_one_live_per_property_date,
--   so once unlinked, a job's completed, in_progress or skipped visit counts
--   as that pool's visit for the day. If the pool also has a live route visit
--   that day, Delete Forever is refused with 23505 on that index. It fails
--   closed: the job stays in the trash with its schedule already cancelled,
--   and Jobs.tsx says why. This is the owner's call; SET NULL is the safe
--   default.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   No reader changes here. v_route_map_stops and TechRouteDetail already
--   treat a cancelled visit as resolved, and RouteDashboard hides it. A
--   technician's trash (JB-07 is a UI fence only) cancels every scheduled
--   visit of that job, other technicians' included; that follows from an
--   action the database allows them.
--
-- DATA
--   Read the counts just before applying; they are not fixed. On 2026-09-17
--   at 08:50 UTC production had 0 visits with job_id set, so 0 scheduled
--   visits on trashed jobs and 0 dangling links, and every data statement
--   below would touch nothing. That stops being true once Schedule Visit
--   (JB-06) ships, because it links each visit it books to its job. This
--   query gives the number of visits the backfill will take off routes, and
--   the number of links to a missing job:
--
--     select count(*) filter (where j.id is not null and j.deleted_at is not null
--                               and v.status = 'scheduled') as backfill,
--            count(*) filter (where j.id is null) as dangling
--       from public.visits v
--       left join public.jobs j on j.company_id = v.company_id and j.id = v.job_id
--      where v.job_id is not null;
--
--   Every row the backfill touches is tagged, so restoring its job puts it
--   back.
--
-- VERSION
--   First committed as 20260917091000_... . Renamed with this lane's other held
--   migration (now 20260917093000_...) after the invoices-ui lane was found
--   to use 20260917090000 as well; the CLI records a migration by its version
--   alone. src/test/db-contracts/migration-versions-unique.test.ts now fails
--   on any tree where two files share one.
--
-- PROOF
--   Dry run on production 2026-09-17 ~08:50 UTC: begin; request.jwt.claims
--   cleared; fixtures in the demo tenant on one of its pools, company_id
--   passed explicitly, dates in 2031; these statements, twice; then a DO
--   block ending in raise exception, so all of it rolled back (checked
--   afterwards: no function, trigger, constraint, index, fixture job, visit,
--   customer, property, billable month or company left, and the demo job
--   counter unchanged at 2161). Inside it:
--     before the migration, a job already trashed with three visits (one
--       scheduled 'gate locked', one completed, one cancelled by hand
--       'customer called'), and a scheduled visit linked to a job id that
--       does not exist. The count query above: backfill 1, dangling 1 (0 and
--       0 without the fixtures)
--     after the migration: the scheduled one -> cancelled
--       '[job-trash] gate locked'; completed and hand-cancelled untouched; the
--       dangling one -> cancelled '[job-trash] ' and unlinked
--     restore that job: back to scheduled 'gate locked'; the hand-cancelled
--       visit stays cancelled
--     trash it again, run the statements a second time: no error; the visit
--       is still '[job-trash] gate locked', not tagged twice; the backfill
--       statement run once more touches 0 rows; the constraint validates
--     trash a job: scheduled -> cancelled '[job-trash] '; a scheduled visit
--       with skip_reason 'gate locked' -> '[job-trash] gate locked';
--       completed, in_progress and a hand-cancelled visit untouched
--     restore: both back to scheduled, skip_reason null and 'gate locked';
--       the hand-cancelled visit stays cancelled
--     trash again, then delete: the cancelled visits keep '[job-trash] ',
--       and every visit of the job is unlinked (job_id null), completed and
--       in_progress ones included
--     delete a job never trashed: its scheduled visit cancelled, tagged and
--       unlinked
--     delete a trashed job whose completed visit shares its pool and date
--       with a live route visit: 23505 on visits_one_live_per_property_date;
--       the job and its link are still there
--     insert a visit with a random job_id, and with Florida's Best Pools' job
--       id: both 23503 on visits_job_same_tenant
--     a throwaway company holding a job, a scheduled and a completed visit,
--       deleted: ok, 0 visits and 0 jobs left
--     as `authenticated` with the demo technician's claims, trash a job
--       through RLS: the job is trashed and the owner's visit on it ->
--       cancelled '[job-trash] '
--     constraint: FOREIGN KEY (company_id, job_id) REFERENCES
--       jobs(company_id, id) ON DELETE SET NULL (job_id), validated
--     triggers as written below; EXECUTE for anon and authenticated false;
--       SECURITY DEFINER with search_path=""; index visits_job_idx created
-- ============================================================================

create or replace function public.jobs_trash_reaches_visits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_tag constant text := '[job-trash] ';
begin
  if tg_op = 'DELETE' then
    -- Still linked here; the foreign key unlinks these after the job is gone.
    update public.visits v
       set status = 'cancelled'::public.visit_status,
           skip_reason = c_tag || coalesce(v.skip_reason, '')
     where v.company_id = old.company_id
       and v.job_id = old.id
       and v.status = 'scheduled'::public.visit_status;
    return old;
  end if;

  if old.deleted_at is null and new.deleted_at is not null then
    update public.visits v
       set status = 'cancelled'::public.visit_status,
           skip_reason = c_tag || coalesce(v.skip_reason, '')
     where v.company_id = new.company_id
       and v.job_id = new.id
       and v.status = 'scheduled'::public.visit_status;
  elsif old.deleted_at is not null and new.deleted_at is null then
    -- Only what the trash cancelled: a visit cancelled by hand stays cancelled.
    update public.visits v
       set status = 'scheduled'::public.visit_status,
           skip_reason = nullif(substr(v.skip_reason, length(c_tag) + 1), '')
     where v.company_id = new.company_id
       and v.job_id = new.id
       and v.status = 'cancelled'::public.visit_status
       and left(v.skip_reason, length(c_tag)) = c_tag;
  end if;
  return null;
end
$$;

revoke all on function public.jobs_trash_reaches_visits() from public, anon, authenticated;

comment on function public.jobs_trash_reaches_visits() is
  'JB-09. Trashing a job cancels its scheduled visits, tagged ''[job-trash] '' in skip_reason; restoring it puts back only the tagged rows; deleting it cancels them first. SECURITY DEFINER because visits RLS lets a technician update only their own visits while any role may trash a job; only scheduled visits are touched, since in_progress is a technician on site and completed or skipped is history. EXECUTE is revoked from the app roles; do not re-grant.';

drop trigger if exists jobs_trash_reaches_visits on public.jobs;
create trigger jobs_trash_reaches_visits
  after update of deleted_at on public.jobs
  for each row
  when (old.deleted_at is distinct from new.deleted_at)
  execute function public.jobs_trash_reaches_visits();

comment on trigger jobs_trash_reaches_visits on public.jobs is
  'JB-09: trash cancels the job''s scheduled visits (tagged), restore reinstates only the tagged ones. Every trash writer (job page, bulk action, REST) sets only deleted_at, so this is the one place that reaches visits.';

drop trigger if exists jobs_delete_reaches_visits on public.jobs;
create trigger jobs_delete_reaches_visits
  before delete on public.jobs
  for each row
  execute function public.jobs_trash_reaches_visits();

comment on trigger jobs_delete_reaches_visits on public.jobs is
  'JB-09: cancels the job''s scheduled visits before the delete. BEFORE, so it runs while visits.job_id still names the job; visits_job_same_tenant then unlinks them.';

-- Jobs already in the trash when this is applied. The trigger fires only when
-- deleted_at changes, so a job trashed before it existed would keep its
-- scheduled visits on the route for good. Schedule Visit has linked new visits
-- to their job since JB-06, so by the time this is applied there can be such
-- rows (see DATA for the count to read first). They are tagged the same way,
-- so a later Restore puts them back like any other trash. A second run touches
-- nothing, because these rows are no longer 'scheduled'.
update public.visits v
   set status = 'cancelled'::public.visit_status,
       skip_reason = '[job-trash] ' || coalesce(v.skip_reason, '')
  from public.jobs j
 where j.company_id = v.company_id
   and j.id = v.job_id
   and j.deleted_at is not null
   and v.status = 'scheduled'::public.visit_status;

-- Visits linked to a job that does not exist, in its company: take the
-- scheduled ones off the route the same way a delete would, then unlink all
-- of them so the constraint can be validated.
update public.visits v
   set status = 'cancelled'::public.visit_status,
       skip_reason = '[job-trash] ' || coalesce(v.skip_reason, '')
 where v.job_id is not null
   and v.status = 'scheduled'::public.visit_status
   and not exists (select 1 from public.jobs j where j.company_id = v.company_id and j.id = v.job_id);

update public.visits v
   set job_id = null
 where v.job_id is not null
   and not exists (select 1 from public.jobs j where j.company_id = v.company_id and j.id = v.job_id);

alter table public.visits drop constraint if exists visits_job_same_tenant;
alter table public.visits add constraint visits_job_same_tenant
  foreign key (company_id, job_id) references public.jobs(company_id, id)
  on delete set null (job_id) not valid;
alter table public.visits validate constraint visits_job_same_tenant;

comment on constraint visits_job_same_tenant on public.visits is
  'JB-09 / XC-21: a visit names a job of its own company, or none. ON DELETE SET NULL (job_id) only, so deleting a job unlinks its visits and keeps their readings, photos and checklists; company_id is never nulled. Not CASCADE: that would delete a completed visit''s history with the job.';

-- The foreign key's lookups on job delete, and the trigger's updates.
create index if not exists visits_job_idx on public.visits (company_id, job_id) where job_id is not null;
