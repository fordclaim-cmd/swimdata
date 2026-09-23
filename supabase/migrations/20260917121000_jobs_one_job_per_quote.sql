-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
-- The index build takes a SHARE lock on public.jobs, which is brief for a
-- table this size (21 jobs carried a quote_id on the day this was written).
--
-- ============================================================================
-- ONE JOB PER QUOTE
--
-- WHAT WAS WRONG (XC-02)
--   Mark as Approved, Archive and the list's bulk Archive wrote their status
--   over a quote that had already become a job. The quote page turned Convert
--   to Job off only while status = 'converted', so it came back on, and
--   pressing it inserted a second job from the same quote. jobs.quote_id had
--   only a plain btree index (jobs_quote_id_idx), so nothing refused it.
--
-- WHAT THE CODE DOES NOW, AND WHY THIS IS STILL NEEDED
--   The status writes are fenced to quotes that are not converted, and Convert
--   to Job (quote page and new-quote form) reads the quote's jobs before it
--   inserts one. But that is a read followed by an insert: two tabs pressing
--   Convert at the same moment, a stale tab, or a typed /jobs/new?quoteId=
--   (which checks nothing) can still make a second job from one quote. This
--   index is the backstop. The screens show "Already converted" when it
--   refuses an insert, and db-errors.ts explains it on every other screen.
--
-- WHAT COUNTS
--   Every job with a quote_id, trashed jobs included. That is the rule
--   existingJobForQuote (src/lib/quote-conversion.ts) and the QT-05 delete
--   check already use: a trashed job still came from the quote and can be
--   restored, and with no deleted_at predicate restoring it can never collide
--   with a live job. Delete Forever frees the quote. jobs_quote_id_idx stays.
--
-- Production on 2026-09-17: no quote_id is shared by two jobs, trashed or
-- live. The guard below re-checks that at apply time and stops, naming the
-- quote, rather than failing halfway through the index build.
-- ============================================================================

do $$
declare
  dup uuid;
begin
  select quote_id into dup
    from public.jobs
   where quote_id is not null
   group by quote_id
  having count(*) > 1
   limit 1;
  if dup is not null then
    raise exception 'jobs_one_job_per_quote: quote % already has more than one job; resolve that before applying', dup;
  end if;
end $$;

create unique index if not exists jobs_one_job_per_quote
  on public.jobs (quote_id)
  where quote_id is not null;

comment on index public.jobs_one_job_per_quote is
  'One job per quote, trashed jobs included (the rule existingJobForQuote and the QT-05 delete check use). Delete Forever frees the quote.';
