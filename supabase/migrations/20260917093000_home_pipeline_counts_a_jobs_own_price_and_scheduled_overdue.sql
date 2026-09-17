-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
-- Nothing in the app changes with it: the function keeps its name, signature,
-- jsonb keys and grants, so WorkflowPipeline.tsx reads it the same before and
-- after. Only the numbers on Home change (see WHAT THE OWNER WILL SEE).
--
-- ============================================================================
-- THE HOME PIPELINE COUNTS A JOB'S OWN PRICE, AND OVERDUE BY THE SCHEDULE
--
-- WHAT WAS WRONG
--   XC-18. The jobs money (Requires invoicing, Active, Unscheduled) summed only
--   the linked quote's amount_total, under a comment saying a job carries no
--   price of its own. It does: jobs.estimated_cost_cents, the integer-cent
--   truth jobs_reconcile_money keeps (20260828120405), which every quote
--   conversion copies the quote total into and JobCreate sets for a job made
--   without a quote. Jobs, Reports, Home's tiles and the job page all read it.
--   On production 283 of 304 live jobs had no quote, 282 of them priced, and
--   the pipeline counted $0 for each. Of the 21 quote-linked jobs in the demo
--   tenant, 20 carried a job price different from the quote's.
--
--   XC-19. Overdue work orders were `due_date < current_date and status in
--   ('new', 'triaged', 'scheduled')`. Nothing in the app writes due_date
--   (RequestCreate, RequestDetail and the portal's create_request set
--   scheduled_date), so only seeded and QA rows carried one. The Overdue row
--   links to the Work Orders page, whose Overdue tab, like Home's Open items,
--   counts status 'new' past its scheduled_date. The demo tenant's pill read
--   141 while the page it opened listed 1; Florida's Best Pools read 4 against
--   0. And current_date is UTC's date, a day ahead of every US company each
--   evening.
--
-- THE FIX
--   1. A job's value is coalesce(nullif(estimated_cost_cents, 0),
--      quote.amount_total, 0). 0 means "no price" (20260828120405), and only
--      then does the linked quote stand in. The quote stays pinned to the
--      job's company.
--   2. Overdue is `status = 'new' and scheduled_date < today`, the Work Orders
--      page's and Home's definition. due_date is no longer read.
--   3. `today` is the company's own calendar date,
--      (now() at time zone companies.timezone)::date, converted directly.
--
-- DECISIONS RECORDED
--   Overdue counts status 'new' only. The rejected alternative kept triaged
--   and scheduled with coalesce(due_date, scheduled_date); it leaves a pill
--   whose number the page it opens never shows (141 against 1 in the demo
--   tenant).
--
--   The time zone is converted with no pg_timezone_names check and no
--   fallback. That view reads all ~1,200 zones on every call and is not
--   cached: one lookup took about 76ms on production, six times this whole
--   function (12.5ms). companies.timezone is NOT NULL with a default, only the
--   owner may update companies, Settings writes it from a fixed list, and all
--   28 production rows hold a valid zone. A value Postgres does not recognise
--   raises 22023, so that one company's Home shows the pipeline's existing
--   error state rather than counts against a guessed day, the same refusal
--   auto-send-visit-reports makes ('unknown_timezone'). The conversion runs
--   only on the caller's own company row, so no other tenant is affected.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   The invoice Past due bucket still compares due_date with UTC's
--   current_date, so an invoice turns past due 4 to 5 hours early each US
--   evening. That is older than this and left for a follow-up.
--
--   XC-17 (who may see this money) landed on main in f7f32ce as a change to
--   Home and WorkflowPipeline.tsx only, and left this function's body alone.
--   Any later change to the function is create-or-replace, so it must start
--   from this body. src/test/db-contracts/workflow-pipeline-summary.test.ts
--   reads the last migration that defines the function and fails if job
--   money, Overdue or the direct time-zone conversion is lost.
--
--   This file was first committed as 20260917090000_..., the version the
--   invoices-ui lane also gave its own held migration. The CLI records a
--   migration by that number alone, so one of the two would have been skipped
--   or refused; it was renamed before either lane merged. The SQL did not
--   change, so the dry run below still stands.
--
-- WHAT THE OWNER WILL SEE (read-only figures, 2026-09-17 03:58 UTC)
--   My Pool Company (demo): Requires invoicing $15,139.43 -> $68,375.00;
--     Active $28,007.25 -> $83,535.00; Unscheduled $15,595.25 -> $44,340.00;
--     Overdue work orders 141 -> 1.
--   Florida's Best Pools: jobs money $0 -> $165.00 / $330.00 / $330.00;
--     Overdue 4 -> 0.
--
-- PROOF
--   Dry run on production 2026-09-17 ~05:05 UTC: begin; request.jwt.claims
--   cleared; the current function called under each tenant's claims; these
--   statements; the same calls again; then a DO block ending in raise
--   exception, so all of it rolled back (checked afterwards: the old body,
--   comment, ACL and the demo company's time zone all unchanged). Local date
--   2026-09-17 in America/New_York. Inside it:
--     demo jobs cents   before 1513943 / 2800725 / 1559525
--                       after  6837500 / 8353500 / 4434000
--       (requires invoicing / active / unscheduled; counts 75 / 99 / 47
--       unchanged)
--     demo Overdue      before 141, after 1 (new 49, triaged 49 unchanged)
--     Florida's Best Pools jobs cents 0 / 0 / 0 -> 16500 / 33000 / 33000;
--       Overdue 4 -> 0
--     quotes and invoices buckets identical before and after
--     no company claim: every key present, every value 0
--     timing, demo claims, best of calls 2-6: before 7.39ms, after 7.33ms
--       (no time-zone lookup cost)
--     ACL {postgres, service_role, authenticated}; EXECUTE for anon false,
--       authenticated true, service_role true; SECURITY DEFINER, stable,
--       search_path=public
--     demo companies.timezone set to 'Not/AZone' inside the transaction:
--       the demo call raised 22023 time zone "Not/AZone" not recognized;
--       Florida's Best Pools' call in the same transaction returned normally
-- ============================================================================

create or replace function public.workflow_pipeline_summary()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- `today` is the company's own calendar date: a work order scheduled for
  -- today is not overdue until the company's day is over, not UTC's. The
  -- conversion runs only on the caller's own company row, so another tenant's
  -- value never reaches this call. A zone Postgres does not recognise raises,
  -- and Home shows the pipeline's error state rather than counting against a
  -- guessed day. Do not validate it through pg_timezone_names: that reads
  -- every zone on each call (about 76ms on production, six times this whole
  -- function).
  --
  -- With no company claim (anon, or a JWT that predates the claim) this CTE
  -- yields no row. Every other CTE joins it and the final select reads
  -- ungrouped aggregates, so every bucket comes back zero rather than leaking
  -- a neighbouring tenant's numbers.
  with tenant as (
    select c.id as company_id,
           (now() at time zone c.timezone)::date as today
      from public.companies c
     where c.id = auth_company_id()
  ),
  wo as (
    -- Overdue is the Work Orders page's and Home's definition: a new work
    -- order whose scheduled day has passed in the company's time zone.
    -- due_date is not read; nothing in the app writes it.
    select
      count(*) filter (where w.status = 'new')::int     as new,
      count(*) filter (where w.status = 'triaged')::int as triaged,
      count(*) filter (where w.status = 'new' and w.scheduled_date < t.today)::int as overdue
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
    -- A job's value is its own estimated_cost_cents, the one truth
    -- jobs_reconcile_money keeps and every quote conversion copies the quote
    -- total into. 0 means "no price" (20260828120405), and only then does the
    -- linked quote's amount_total stand in. LEFT JOIN so a job with no quote
    -- still counts. The quote is pinned to the job's company so a stray
    -- cross-tenant quote_id can never add money here.
    select
      count(*) filter (where jb.status = 'complete')::int as requires_invoicing_count,
      coalesce(sum(coalesce(nullif(jb.estimated_cost_cents, 0), qt.amount_total, 0)) filter (where jb.status = 'complete'), 0)::bigint as requires_invoicing_cents,
      count(*) filter (where jb.status in ('scheduled', 'in_progress'))::int as active_count,
      coalesce(sum(coalesce(nullif(jb.estimated_cost_cents, 0), qt.amount_total, 0)) filter (where jb.status in ('scheduled', 'in_progress')), 0)::bigint as active_cents,
      count(*) filter (where jb.status = 'unscheduled')::int as unscheduled_count,
      coalesce(sum(coalesce(nullif(jb.estimated_cost_cents, 0), qt.amount_total, 0)) filter (where jb.status = 'unscheduled'), 0)::bigint as unscheduled_cents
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

-- The grants, restated BY NAME as 20260828010258 set them. `revoke ... from
-- public` alone is not enough: Supabase's default privileges grant EXECUTE on
-- functions in public directly to anon and authenticated, and a direct grant
-- survives a revoke from PUBLIC. create or replace keeps the existing ACL, so
-- this only makes the file correct on its own.
revoke all     on function public.workflow_pipeline_summary() from public;
revoke execute on function public.workflow_pipeline_summary() from anon, authenticated;
grant  execute on function public.workflow_pipeline_summary() to authenticated, service_role;

comment on function public.workflow_pipeline_summary() is
  'Workflow pipeline header counts and integer-cent totals for the caller''s tenant, as one jsonb row. Job money is the job''s own estimated_cost_cents, with the linked quote''s amount_total only when the job has no price. Overdue is new work orders past their scheduled date in the company''s time zone. SECURITY DEFINER; the tenant fence is the explicit auth_company_id() filter, matching v_company_usage. EXECUTE is deliberately revoked from anon; do not re-grant.';
