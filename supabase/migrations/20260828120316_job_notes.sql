-- ============================================================================
-- job_notes — plain internal notes on a job.
--
-- WHY THIS TABLE EXISTS
--   Confirmed absent before writing this: there is no notes / job_notes /
--   job_comments relation in public. customer_comments and work_order_comments
--   exist and NEITHER carries a job_id.
--
--   jobs.description is NOT this. It is the job's INSTRUCTIONS — JobCreate
--   writes it from the line-item descriptions — and it is not append-only, so
--   repurposing it as a note thread would destroy that field on the first note.
--
-- WHY IT IS SHAPED LIKE customer_comments
--   Deliberately a near-copy (id, <parent>_id, user_id, body, created_at,
--   company_id) so the existing note renderers — WorkOrderNotes.tsx,
--   LeadCommentsPanel.tsx — transfer with no new idiom to learn.
--
-- KEPT DUMB ON PURPOSE
--   Body text, author, timestamp. No mentions, no pinning, no edit history.
--
-- user_id IS NULLABLE AND HAS NO FK
--   A deleted staff member's notes survive as "Unknown" rather than being
--   taken down with them. There is intentionally no auth.users FK: the row
--   outlives the account, and the client resolves the name from the profiles
--   list it already holds, falling back to "Unknown" when nothing matches.
-- ============================================================================

create table if not exists public.job_notes (
  id uuid primary key default gen_random_uuid(),

  -- Bare uuid; the tenant-composite FK is added after tenantize().
  job_id uuid not null,

  -- The auth user who wrote it (= profiles.id; see the job_time_entries
  -- migration header for why those are the same value by construction).
  user_id uuid,

  body text not null check (length(btrim(body)) > 0),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

select public.tenantize('job_notes');

alter table public.job_notes
  drop constraint if exists job_notes_job_same_tenant;
alter table public.job_notes
  add constraint job_notes_job_same_tenant
  foreign key (company_id, job_id) references public.jobs(company_id, id)
  on delete cascade;

create index if not exists job_notes_job_created_idx
  on public.job_notes (job_id, created_at desc);

drop trigger if exists touch_job_notes_updated_at on public.job_notes;
create trigger touch_job_notes_updated_at
  before update on public.job_notes
  for each row execute function public.touch_updated_at();

-- ── Policies ────────────────────────────────────────────────────────────────
-- Read: anyone in the tenant (tenant_select from tenantize(), left as is —
-- an internal note is for the whole office).
--
-- Write, via the house role_fence() from 20260827120000 (RESTRICTIVE policies
-- that AND with tenant_write and leave SELECT alone):
--   INSERT  staff, and you may only write as yourself — an attributed note
--           signed with somebody else's name is worse than no note.
--   UPDATE  staff, own notes only.
--   DELETE  see the override below.
--
-- read_only / reporter writes nothing, which is what usePermissions.ts already
-- claims in the client (canAddNotes = false) and what this makes true in the
-- database.
select public.role_fence(
  'job_notes',
  array['owner','dispatcher','office','tech'],   -- insert
  array['owner','dispatcher','office','tech'],   -- update
  array['owner','dispatcher','office','tech'],   -- delete (overridden below)
  $$ user_id = (select auth.uid()) $$,           -- _update_extra
  $$ user_id = (select auth.uid()) $$            -- _insert_extra
);

-- role_fence() has an _insert_extra and an _update_extra but no _delete_extra,
-- and the rule wanted here is "your own, OR back office may remove anyone's" —
-- one predicate, not two policies (restrictive policies AND, so a second one
-- could only ever narrow this further, never express the OR). Replace the
-- generated delete fence with the same shape, keeping the name so the policy
-- set still reads as the standard trio. The tenant term is restated so
-- assertion 9 of supabase/tests/tenant_isolation.sql stays true.
drop policy if exists role_fence_delete on public.job_notes;
create policy role_fence_delete on public.job_notes
  as restrictive for delete to authenticated
  using (
    company_id = (select public.auth_company_id())
    and (select public.has_company_role(array['owner','dispatcher','office','tech']))
    and (
      user_id = (select auth.uid())
      or (select public.has_company_role(array['owner','dispatcher','office']))
    )
  );

-- Supabase's default privileges hand anon and authenticated ALL on a new table.
-- The sweep in 20260827120000 ran before this table existed, so state it here.
revoke all on public.job_notes from anon;
revoke truncate, references, trigger on public.job_notes from authenticated;
grant select, insert, update, delete on public.job_notes to authenticated;
grant all on public.job_notes to service_role;

comment on table public.job_notes is
  'Internal notes on a job. Not customer-visible: the client portal has no job branch, and must not grow one that reads this table.';
comment on column public.job_notes.user_id is
  'Author auth uid. Nullable so a departed staff member''s notes survive as "Unknown" instead of being deleted with the account.';
