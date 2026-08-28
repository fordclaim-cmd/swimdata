-- ============================================================================
-- jobs money: ONE truth, enforced by the database.
--
-- THE DEFECT
--   jobs carries two records of the same two numbers, with nothing keeping
--   them in step:
--     estimated_cost_cents / actual_cost_cents   integer NOT NULL  (cents)
--     estimated_cost       / actual_cost         numeric NULL      (dollars)
--
--   MEASURED on this database 2026-08-28, before this migration:
--     304 jobs total
--     302 with estimated_cost_cents set
--     299 with estimated_cost NULL
--     299 rows where estimated_cost is distinct from estimated_cost_cents/100
--     299 rows where actual_cost    is distinct from actual_cost_cents/100
--       0 rows where both sides are populated AND disagree
--
--   JobDetail reads only the NUMERIC columns, so the profitability card reports
--   $0.00 revenue on essentially every real job. Zero hard conflicts means this
--   backfill is lossless: nothing has to be chosen between, only filled in.
--
-- THE REMEDY, AND WHY IT IS A TRIGGER
--   This is the identical defect class that 20260827233541 fixed for quote line
--   items, and it takes the identical remedy: derive in ONE place, in the
--   database, rather than asking every writer (JobCreate's insert, the
--   quote-to-job conversion in QuoteDetail/QuoteCreate, JobDetail's update, the
--   seed) to write both columns correctly forever. Writers only ever get this
--   right until the next writer is added.
--
-- DIRECTION OF TRUTH: CENTS WINS
--   It is the NOT NULL column, it is what the newer writer (JobCreate) sets,
--   and cents -> dollars is exact while dollars -> cents is a rounding.
--
-- SIDE EFFECT WORTH KNOWING
--   After this runs, estimated_cost / actual_cost are never NULL again: a job
--   with no price reads 0.00 rather than NULL. Readers should prefer the _cents
--   columns and treat 0 as "no price", which is what the job page's margin card
--   does (it renders an em dash, never 0%).
--
--   e2e/lifecycle.spec.ts:399 asserts Number(job.estimated_cost) ===
--   TOTAL_CENTS/100 after a quote conversion. This trigger makes that assertion
--   true by construction instead of by luck.
-- ============================================================================

create or replace function public.jobs_reconcile_money()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- INSERT, or an UPDATE that moved only one side of a pair: fill the other.
  -- When both sides moved and disagree, cents wins (see header).
  if tg_op = 'INSERT' then
    if new.estimated_cost_cents = 0 and new.estimated_cost is not null then
      new.estimated_cost_cents := round(new.estimated_cost * 100)::integer;
    end if;
    if new.actual_cost_cents = 0 and new.actual_cost is not null then
      new.actual_cost_cents := round(new.actual_cost * 100)::integer;
    end if;
  else
    if new.estimated_cost_cents is distinct from old.estimated_cost_cents then
      null;  -- cents moved: it wins, dollars is recomputed below
    elsif new.estimated_cost is distinct from old.estimated_cost
          and new.estimated_cost is not null then
      new.estimated_cost_cents := round(new.estimated_cost * 100)::integer;
    end if;

    if new.actual_cost_cents is distinct from old.actual_cost_cents then
      null;
    elsif new.actual_cost is distinct from old.actual_cost
          and new.actual_cost is not null then
      new.actual_cost_cents := round(new.actual_cost * 100)::integer;
    end if;
  end if;

  -- Dollars is always the mirror of cents once the above has settled.
  new.estimated_cost := new.estimated_cost_cents / 100.0;
  new.actual_cost    := new.actual_cost_cents / 100.0;
  return new;
end
$$;

-- PostgREST exposes every function in `public` as an RPC endpoint. Revoke BY
-- NAME — revoking from PUBLIC alone does not work on Supabase, because anon and
-- authenticated hold their own grants.
revoke all on function public.jobs_reconcile_money() from public, anon, authenticated;

drop trigger if exists jobs_reconcile_money on public.jobs;
create trigger jobs_reconcile_money
  before insert or update on public.jobs
  for each row execute function public.jobs_reconcile_money();

-- ── Backfill ────────────────────────────────────────────────────────────────
-- Cents first, where dollars is the only record we have, then mirror back.
update public.jobs
   set estimated_cost_cents = round(estimated_cost * 100)::integer
 where estimated_cost_cents = 0 and estimated_cost is not null;

update public.jobs
   set actual_cost_cents = round(actual_cost * 100)::integer
 where actual_cost_cents = 0 and actual_cost is not null;

update public.jobs
   set estimated_cost = estimated_cost_cents / 100.0,
       actual_cost    = actual_cost_cents / 100.0
 where estimated_cost is distinct from estimated_cost_cents / 100.0
    or actual_cost    is distinct from actual_cost_cents / 100.0;

-- Now that the data agrees, make disagreement impossible to introduce by hand.
-- The trigger fires for direct SQL writes too, so this constraint should never
-- fire in practice: it is the audit, not the mechanism. NOT VALID then VALIDATE
-- keeps the exclusive lock short on a table this size.
alter table public.jobs drop constraint if exists jobs_money_agrees;
alter table public.jobs
  add constraint jobs_money_agrees
  check (
    (estimated_cost is null or estimated_cost_cents = round(estimated_cost * 100))
    and (actual_cost is null or actual_cost_cents = round(actual_cost * 100))
  ) not valid;

alter table public.jobs validate constraint jobs_money_agrees;

comment on function public.jobs_reconcile_money() is
  'jobs.estimated_cost/actual_cost (dollars) are mirrors of the _cents columns. Cents is the truth. Readers should prefer the _cents columns.';
comment on column public.jobs.estimated_cost is
  'DOLLARS mirror of estimated_cost_cents, maintained by jobs_reconcile_money(). Do not write it as the source of truth; write the _cents column.';
comment on column public.jobs.actual_cost is
  'DOLLARS mirror of actual_cost_cents, maintained by jobs_reconcile_money(). Do not write it as the source of truth; write the _cents column.';
