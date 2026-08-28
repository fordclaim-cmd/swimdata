-- public.workflow_pipeline_summary() -- one jsonb row driving the workflow
-- pipeline header (work orders / quotes / jobs / invoices).
--
-- Why this is a database aggregate and not a fetch-and-count in the client:
-- PostgREST caps a read at 1000 rows and a client-side .limit() cannot raise
-- that ceiling. The seeded tenant alone has ~1090 invoices, so any browser-side
-- count would silently under-report. The counts and the money are computed
-- server side, in ONE pass per table via filtered aggregates.
--
-- Tenancy: SECURITY DEFINER, so RLS on the four base tables does not apply
-- inside the body. The tenant fence is therefore explicit and is the same
-- idiom the view public.v_company_usage already uses -- filter on
-- auth_company_id(). If the caller has no company_id claim (anon, or a JWT
-- that predates the claim) auth_company_id() returns null, the join to `tenant`
-- matches nothing, and every bucket comes back zero rather than leaking a
-- neighbouring tenant's numbers.
--
-- Money is integer cents end to end. Every sum is coalesced so a bucket with no
-- rows reports 0, never null -- the contract promises every key is always
-- present and numeric.
--
-- Soft deletes: only `jobs` carries deleted_at, and it is excluded. `invoices`
-- carries voided_at / written_off_at; those rows always sit in the `void` and
-- `bad_debt` statuses, which the invoice buckets already exclude by status, but
-- the timestamps are checked too so a future row that is voided without a
-- status change cannot re-enter the awaiting / past-due money. `quotes` and
-- `work_orders` have no soft-delete column.

create or replace function public.workflow_pipeline_summary()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with tenant as (
    select auth_company_id() as company_id
  ),
  wo as (
    select
      count(*) filter (where w.status = 'new')::int     as new,
      count(*) filter (where w.status = 'triaged')::int as triaged,
      count(*) filter (
        where w.due_date < current_date
          and w.status in ('new', 'triaged', 'scheduled')
      )::int as overdue
    from public.work_orders w
    join tenant t on t.company_id = w.company_id
  ),
  q as (
    select
      count(*) filter (where s.status = 'approved')::int as approved_count,
      coalesce(sum(s.amount_total) filter (where s.status = 'approved'), 0)::bigint as approved_cents,
      count(*) filter (where s.status = 'draft')::int as draft_count,
      coalesce(sum(s.amount_total) filter (where s.status = 'draft'), 0)::bigint as draft_cents,
      count(*) filter (where s.status in ('sent', 'viewed'))::int as awaiting_count,
      coalesce(sum(s.amount_total) filter (where s.status in ('sent', 'viewed')), 0)::bigint as awaiting_cents
    from public.quotes s
    join tenant t on t.company_id = s.company_id
  ),
  j as (
    -- A job carries no price of its own; its value is its linked quote's
    -- amount_total. LEFT JOIN so a job with no quote still COUNTS and simply
    -- contributes 0 to the money. The quote is pinned to the same company as
    -- the job so a stray cross-tenant quote_id can never add money here.
    select
      count(*) filter (where jb.status = 'complete')::int as requires_invoicing_count,
      coalesce(sum(qt.amount_total) filter (where jb.status = 'complete'), 0)::bigint as requires_invoicing_cents,
      count(*) filter (where jb.status in ('scheduled', 'in_progress'))::int as active_count,
      coalesce(sum(qt.amount_total) filter (where jb.status in ('scheduled', 'in_progress')), 0)::bigint as active_cents,
      count(*) filter (where jb.status = 'unscheduled')::int as unscheduled_count,
      coalesce(sum(qt.amount_total) filter (where jb.status = 'unscheduled'), 0)::bigint as unscheduled_cents
    from public.jobs jb
    join tenant t on t.company_id = jb.company_id
    left join public.quotes qt
      on qt.id = jb.quote_id
     and qt.company_id = jb.company_id
    where jb.deleted_at is null
  ),
  inv as (
    select
      count(*) filter (where i.status in ('sent', 'partial'))::int as awaiting_count,
      coalesce(sum(greatest(i.amount_due - i.amount_paid, 0))
               filter (where i.status in ('sent', 'partial')), 0)::bigint as awaiting_cents,
      count(*) filter (where i.status = 'draft')::int as draft_count,
      coalesce(sum(i.amount_due) filter (where i.status = 'draft'), 0)::bigint as draft_cents,
      count(*) filter (
        where i.status in ('sent', 'partial') and i.due_date < current_date
      )::int as past_due_count,
      coalesce(sum(greatest(i.amount_due - i.amount_paid, 0)) filter (
        where i.status in ('sent', 'partial') and i.due_date < current_date
      ), 0)::bigint as past_due_cents
    from public.invoices i
    join tenant t on t.company_id = i.company_id
    where i.voided_at is null
      and i.written_off_at is null
  )
  select jsonb_build_object(
    'work_orders', jsonb_build_object(
      'new',     coalesce(wo.new, 0),
      'triaged', coalesce(wo.triaged, 0),
      'overdue', coalesce(wo.overdue, 0)
    ),
    'quotes', jsonb_build_object(
      'approved_count', coalesce(q.approved_count, 0),
      'approved_cents', coalesce(q.approved_cents, 0),
      'draft_count',    coalesce(q.draft_count, 0),
      'draft_cents',    coalesce(q.draft_cents, 0),
      'awaiting_count', coalesce(q.awaiting_count, 0),
      'awaiting_cents', coalesce(q.awaiting_cents, 0)
    ),
    'jobs', jsonb_build_object(
      'requires_invoicing_count', coalesce(j.requires_invoicing_count, 0),
      'requires_invoicing_cents', coalesce(j.requires_invoicing_cents, 0),
      'active_count',             coalesce(j.active_count, 0),
      'active_cents',             coalesce(j.active_cents, 0),
      'unscheduled_count',        coalesce(j.unscheduled_count, 0),
      'unscheduled_cents',        coalesce(j.unscheduled_cents, 0)
    ),
    'invoices', jsonb_build_object(
      'awaiting_count', coalesce(inv.awaiting_count, 0),
      'awaiting_cents', coalesce(inv.awaiting_cents, 0),
      'draft_count',    coalesce(inv.draft_count, 0),
      'draft_cents',    coalesce(inv.draft_cents, 0),
      'past_due_count', coalesce(inv.past_due_count, 0),
      'past_due_cents', coalesce(inv.past_due_cents, 0)
    )
  )
  from wo, q, j, inv;
$$;

-- Lock the grants down BY NAME.
--
-- `revoke ... from public` alone is not enough and the SQL reads as if it were:
-- Supabase's default privileges grant EXECUTE on new functions in the `public`
-- schema DIRECTLY to `anon` and `authenticated`, and a direct grant survives a
-- revoke from the PUBLIC pseudo-role. That exact mistake shipped in this repo
-- last week (see 20260828001645). So both roles are named explicitly, and only
-- then is EXECUTE granted back to the role the app actually authenticates as.
--
-- The browser calls this over PostgREST with a user JWT, i.e. as
-- `authenticated`; `service_role` keeps it for edge functions and back-office
-- jobs. `anon` gets nothing -- an unauthenticated caller has no company_id
-- claim and has no business reaching a tenant aggregate at all.
revoke all     on function public.workflow_pipeline_summary() from public;
revoke execute on function public.workflow_pipeline_summary() from anon, authenticated;
grant  execute on function public.workflow_pipeline_summary() to authenticated, service_role;

comment on function public.workflow_pipeline_summary() is
  'Workflow pipeline header counts and integer-cent totals for the caller''s tenant, as one jsonb row. SECURITY DEFINER; the tenant fence is the explicit auth_company_id() filter, matching v_company_usage. EXECUTE is deliberately revoked from anon; do not re-grant.';
