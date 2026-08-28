-- ============================================================================
-- visits.title — the visit title the dialog already collects gets somewhere
-- to land.
--
-- THE DEFECT
--   src/components/ScheduleVisitDialog.tsx holds `visitTitle` in state (L44)
--   and renders it as a labelled, editable "Visit title" field prefilled with
--   `${customerName} - ${jobTypeLabel}` (L163-165). The insert at L105 then
--   writes property_id, agent_id, scheduled_date, visit_type, status, notes,
--   scheduled_time and job_id — and NOT the title. It could not: public.visits
--   had no title column. Confirmed against information_schema across all 33
--   columns before writing this.
--
--   The typing is discarded on every save, including the edit the user made
--   deliberately after seeing the prefill. The job page's "Title and
--   instructions" column therefore has only `notes` to show.
--
--   Column ONLY. Making ScheduleVisitDialog send it is a code change owned by
--   another agent.
--
-- WHY PLAIN NULLABLE TEXT
--   * NULLABLE, no default. The dialog computes its prefill from the customer
--     and job type at render time; the database has no business inventing a
--     title for the 11,773 visits that predate the field, and a default would
--     make "never titled" indistinguishable from "titled deliberately".
--   * NOT backfilled, for the same reason. Synthesising "<customer> - <job
--     type>" onto 11,773 historical rows would manufacture a record of
--     something no one ever typed.
--   * `text`, matching every other free-text column on this table (notes,
--     office_notes, tech_notes, skip_reason, missed_reason). No length cap:
--     none of its siblings has one.
--
--   Adding a nullable column with no default is catalogue-only in PostgreSQL
--   11+, so this does not rewrite the 11,773 existing rows.
--
-- RLS AND GRANTS: CONFIRMED, NOT ASSUMED
--   * pg_class.relacl on visits holds TABLE-level grants (authenticated=arwdm)
--     and pg_attribute.attacl is NULL on all 33 columns — zero column-level
--     ACLs — so a new column is covered by the existing grants automatically.
--     Column-scoped grants would NOT have extended to it; hence the check.
--   * visits has relrowsecurity AND relforcerowsecurity = true and carries
--     tenant_all plus role_fence_insert/update/delete. All are row-level and
--     name no column list, so they cover this column unchanged. In particular
--     role_fence_update already confines a tech to visits where
--     `agent_id = auth.uid()`, so a tech cannot retitle a colleague's visit.
--
-- NO INDEX, DELIBERATELY
--   Nothing filters, sorts or searches visits by title. The job page loads a
--   job's visits by job_id and renders the title as a label. If a visit search
--   is built later it should arrive with the trigram/FTS index its query needs.
-- ============================================================================

alter table public.visits
  add column if not exists title text;

comment on column public.visits.title is
  'What the office called this visit, as typed in ScheduleVisitDialog. NULL means untitled — fall back to the job or customer for a label, and do not render an empty string as a title. Not a copy of jobs.title and not derived from it.';

-- Prove the column landed and stayed reachable.
do $$
declare
  col_type    text;
  col_null    text;
  col_default text;
  n_colacl    integer;
begin
  select data_type, is_nullable, column_default
    into col_type, col_null, col_default
    from information_schema.columns
   where table_schema = 'public' and table_name = 'visits'
     and column_name = 'title';

  if col_type is distinct from 'text' then
    raise exception 'visits.title missing or not text (got %)', coalesce(col_type, '<absent>');
  end if;

  if col_null is distinct from 'YES' then
    raise exception 'visits.title must stay nullable; untitled visits are real';
  end if;

  if col_default is not null then
    raise exception
      'visits.title has default % — a default makes "never titled" indistinguishable from a real title', col_default;
  end if;

  select count(*) into n_colacl
    from pg_attribute
   where attrelid = 'public.visits'::regclass and attnum > 0
     and not attisdropped and attacl is not null;

  if n_colacl > 0 then
    raise exception
      'visits now has % column-level ACL(s); title needs an explicit grant to authenticated', n_colacl;
  end if;
end $$;
