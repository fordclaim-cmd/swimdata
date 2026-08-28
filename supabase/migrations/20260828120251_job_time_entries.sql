-- ============================================================================
-- job_time_entries — a tech's labour on a job. One row per clock-in.
--
-- WHY THIS TABLE EXISTS
--   The job page has no record of who worked a job or for how long. Confirmed
--   absent before writing this: there is no time_entries / job_time_entries /
--   labor_entries / timesheets relation in public. The nearest thing,
--   visits.started_at / visits.completed_at, times a VISIT at a property and
--   is unreachable from a job anyway — visits.job_id is NULL on 100% of rows
--   (see ScheduleVisitDialog's visit_type 22P02 bug, fixed in the app layer).
--
--   An OPEN entry (ended_at is null) means "this tech is clocked in right now".
--
-- WHY duration_minutes IS GENERATED, NOT WRITTEN
--   Migration 20260827233541 was written because two hand-maintained records
--   of the same number drift apart. A duration that is DERIVED cannot disagree
--   with its own timestamps. Generated is safe here (unlike the money columns
--   baseline_09 had to un-generate) because nothing in the app writes duration
--   — the client reads it and never sends it.
--
-- WHY THE ONE-OPEN-ENTRY RULE IS AN INDEX, NOT A CLIENT CHECK
--   A read-then-insert ("is one already open?") loses the race against a double
--   tap on a phone with a flaky connection. A partial unique index cannot. The
--   app must translate the resulting 23505 into a human sentence.
--
-- agent_id REFERENCES profiles(id), WHICH IS THE AUTH UID
--   profiles.id is `references auth.users(id)` (baseline_02) and profiles.user_id
--   is a trigger-maintained MIRROR of profiles.id (baseline_09, trigger
--   profiles_user_id_mirrors_id). So `agent_id = auth.uid()` in a policy is an
--   invariant of the schema, not a coincidence of the current 24 rows. This is
--   the same predicate the role fence already uses on visits.agent_id and
--   expenses.entered_by.
--
-- NO LABOUR RATE IS STORED, DELIBERATELY
--   profiles has no hourly/cost rate and company_settings carries only
--   mileage_rate_cents. Cost-per-hour is NOT added here: inventing a rate would
--   fabricate payroll. The Labor card shows hours and says so out loud.
-- ============================================================================

create table if not exists public.job_time_entries (
  id uuid primary key default gen_random_uuid(),

  -- Bare uuids here; the tenant-composite FKs are added after tenantize(),
  -- because company_id does not exist on this table until then.
  job_id   uuid not null,
  agent_id uuid not null,

  started_at timestamptz not null default now(),
  ended_at   timestamptz,
  note       text,

  -- Derived. Null while the entry is still running.
  duration_minutes integer generated always as (
    case
      when ended_at is null then null
      else floor(extract(epoch from (ended_at - started_at)) / 60)::integer
    end
  ) stored,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint job_time_entries_ordered
    check (ended_at is null or ended_at > started_at)
);

-- company_id column, its default, the set_company_id trigger, FORCEd RLS, the
-- tenant_select/tenant_write policies, the company_id index, and the
-- (company_id, id) composite unique.
select public.tenantize('job_time_entries');

-- A child row can never reference a parent in another tenant.
alter table public.job_time_entries
  drop constraint if exists job_time_entries_job_same_tenant;
alter table public.job_time_entries
  add constraint job_time_entries_job_same_tenant
  foreign key (company_id, job_id) references public.jobs(company_id, id)
  on delete cascade;

alter table public.job_time_entries
  drop constraint if exists job_time_entries_agent_same_tenant;
alter table public.job_time_entries
  add constraint job_time_entries_agent_same_tenant
  foreign key (company_id, agent_id) references public.profiles(company_id, id)
  on delete restrict;

-- "One tech cannot have two open entries at once", enforced by the database.
create unique index if not exists job_time_entries_one_open_per_tech
  on public.job_time_entries (agent_id)
  where ended_at is null;

create index if not exists job_time_entries_job_started_idx
  on public.job_time_entries (job_id, started_at desc);

drop trigger if exists touch_job_time_entries_updated_at on public.job_time_entries;
create trigger touch_job_time_entries_updated_at
  before update on public.job_time_entries
  for each row execute function public.touch_updated_at();

-- ── Policies ────────────────────────────────────────────────────────────────
-- These are PAYROLL records. tenantize()'s tenant_write alone would let any
-- authenticated user in the tenant — including a read_only reporter — rewrite
-- a colleague's hours.
--
-- The house idiom for narrowing writes is public.role_fence() from
-- 20260827120000: three RESTRICTIVE per-command policies that AND with
-- tenant_write, leaving SELECT untouched. SELECT is deliberately left tenant-
-- wide because the office Labor card has to total everyone's hours.
--
--   INSERT  staff; a tech may only open an entry for themselves,
--           back office may open one on anyone's behalf.
--   UPDATE  same predicate — a tech may close and annotate only their own row,
--           and the WITH CHECK is the same expression, so a tech cannot
--           reassign an entry to somebody else.
--   DELETE  back office only. Deleting a timesheet row is an office
--           correction, never a tech's own undo.
--
-- Both extras re-state the tenant term via role_fence()'s own prefix, so
-- assertion 9 of supabase/tests/tenant_isolation.sql ("every policy on a
-- company_id table references auth_company_id") stays true.
select public.role_fence(
  'job_time_entries',
  array['owner','dispatcher','office','tech'],   -- insert
  array['owner','dispatcher','office','tech'],   -- update
  array['owner','dispatcher','office'],          -- delete
  $$ (select public.has_company_role(array['owner','dispatcher','office']))
     or agent_id = (select auth.uid()) $$,       -- _update_extra
  $$ (select public.has_company_role(array['owner','dispatcher','office']))
     or agent_id = (select auth.uid()) $$        -- _insert_extra
);

-- Supabase's default privileges hand anon and authenticated ALL on a new table.
-- The sweep in 20260827120000 ran before this table existed, so state it here.
revoke all on public.job_time_entries from anon;
revoke truncate, references, trigger on public.job_time_entries from authenticated;
grant select, insert, update, delete on public.job_time_entries to authenticated;
grant all on public.job_time_entries to service_role;

comment on table public.job_time_entries is
  'Tech labour on a job. ended_at null = currently clocked in; one open entry per tech is enforced by job_time_entries_one_open_per_tech. duration_minutes is generated, never written. agent_id references profiles(id), which IS the auth uid.';
comment on column public.job_time_entries.duration_minutes is
  'GENERATED from started_at/ended_at. Never write it and never keep a second client-side copy.';
comment on column public.job_time_entries.agent_id is
  'profiles.id (= auth.users.id). Not a free-text tech name, and not profiles.user_id spelled differently.';
