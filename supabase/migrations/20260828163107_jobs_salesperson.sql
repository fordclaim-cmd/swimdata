-- ============================================================================
-- jobs.salesperson_id — the job page's "Salesperson" gets an honest source.
--
-- THE DEFECT
--   src/pages/JobCreate.tsx renders a salesperson picker and holds the choice
--   in `salespersonId` (L107, set at L511 / L823). On save it is DROPPED: the
--   insert writes `created_by: user?.id` (L408) and no column receives the
--   picked value. The edit path (L257) then reads the choice back out of
--   `sourceJob.created_by`, so the round trip silently redefines the field as
--   "whoever clicked Save". JobDetail.tsx:1410 renders the Salesperson row
--   from `job.created_by` for the same reason.
--
--   MEASURED 2026-08-28, before this migration:
--     304 jobs total; 6 with created_by set (298 NULL).
--
--   Column ONLY. Making JobCreate persist it is a code change owned by another
--   agent. NOT backfilled from created_by: that would re-assert the very
--   conflation this fixes, and fabricate a salesperson on the 6 rows where
--   created_by is really just the author.
--
-- WHICH STAFF TABLE, AND WHY
--   Checked, not assumed. Of 30 staff FKs in public, 28 target profiles(id);
--   only platform_admins.user_id targets auth.users, and profiles.user_id is
--   never an FK target. profiles.id is `references auth.users(id)` and
--   profiles.user_id is a trigger-maintained mirror of it (baseline_09,
--   profiles_user_id_mirrors_id), so profiles(id) IS the auth uid — JobCreate's
--   picker matches on `a.user_id` (L503) and resolves with no translation.
--
--   The FK uses the TENANT-COMPOSITE form because that is the shape every
--   other FK on THIS table already uses, without exception (customer,
--   property, quote, work_order), and it is what the two newest staff pointers
--   use (job_time_entries.agent_id, user_grants.profile_id). A bare
--   profiles(id) reference would let a job in one tenant name a salesperson in
--   another; the composite cannot. profiles_tenant_uk UNIQUE (company_id, id)
--   already backs it.
--
-- WHY `ON DELETE SET NULL (salesperson_id)` AND NOT A BARE `SET NULL`
--   SET NULL is right for an optional attribution (tasks.assigned_to,
--   visits.agent_id, route_assignments.agent_id and 15 others). RESTRICT is
--   reserved for pointers that must not dangle (job_time_entries.agent_id is a
--   NOT NULL payroll record).
--
--   But a BARE `on delete set null` on a COMPOSITE key nulls EVERY referencing
--   column, company_id included — and jobs.company_id is NOT NULL, so the
--   delete would abort with a not-null violation instead of clearing the
--   salesperson. The column-list form (PostgreSQL 15+; this server is 17.6)
--   nulls only the column named.
--
--   NOTE, out of scope and deliberately NOT changed: the pre-existing
--   jobs_property_same_tenant and jobs_quote_same_tenant carry the bare form
--   over a NOT NULL company_id and have this latent failure today. Flagged for
--   the owner; this migration only declines to copy the mistake.
--
-- RLS AND GRANTS: CONFIRMED, NOT ASSUMED
--   * pg_class.relacl on jobs holds TABLE-level grants (authenticated=arwdm)
--     and pg_attribute.attacl is NULL on all 25 columns — zero column-level
--     ACLs — so a new column is covered by the existing grants automatically.
--     Column-scoped grants would NOT have extended to it; hence the check.
--   * jobs has relrowsecurity AND relforcerowsecurity = true and carries
--     tenant_all, tenant_fence, role_fence_insert/update/delete. All are
--     row-level and name no column list, so they cover this column unchanged.
--     No new policy is needed or wanted.
--
-- NO INDEX, DELIBERATELY
--   No query filters jobs by salesperson. JobDetail resolves the name from an
--   already-loaded profile map (L1410); JobCreate never filters; the only
--   salesperson filter in the product is Quotes.tsx:157, client-side over an
--   already-fetched list. Add an index with the query that needs it.
-- ============================================================================

alter table public.jobs
  add column if not exists salesperson_id uuid;

alter table public.jobs
  drop constraint if exists jobs_salesperson_same_tenant;
alter table public.jobs
  add constraint jobs_salesperson_same_tenant
  foreign key (company_id, salesperson_id) references public.profiles(company_id, id)
  on delete set null (salesperson_id);

comment on column public.jobs.salesperson_id is
  'Who SOLD this job. profiles.id (= auth.users.id). Distinct from created_by, which is only who saved the record; read this column for the Salesperson row, never created_by.';

-- Prove the column, the FK and the inherited privileges landed.
do $$
declare
  col_type text;
  fk_def   text;
  n_colacl integer;
begin
  select data_type into col_type
    from information_schema.columns
   where table_schema = 'public' and table_name = 'jobs'
     and column_name = 'salesperson_id';

  if col_type is distinct from 'uuid' then
    raise exception 'jobs.salesperson_id missing or not uuid (got %)', coalesce(col_type, '<absent>');
  end if;

  select pg_get_constraintdef(oid) into fk_def
    from pg_constraint where conname = 'jobs_salesperson_same_tenant';

  if fk_def is null or fk_def not like '%profiles(company_id, id)%' then
    raise exception 'jobs_salesperson_same_tenant is not the tenant-composite FK (got %)', coalesce(fk_def, '<absent>');
  end if;

  select count(*) into n_colacl
    from pg_attribute
   where attrelid = 'public.jobs'::regclass and attnum > 0
     and not attisdropped and attacl is not null;

  if n_colacl > 0 then
    raise exception
      'jobs now has % column-level ACL(s); salesperson_id needs an explicit grant to authenticated', n_colacl;
  end if;
end $$;
