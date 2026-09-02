-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-02.
-- A one-row data fix plus two CHECKs on quotes (a money table); the automated
-- apply was not attempted for that reason. Apply with `supabase db push`, or
-- paste into the SQL editor. Re-runnable.
--
-- ============================================================================
-- quotes.deposit_type / deposit_mode: SAY WHAT THE READERS ASSUME
--
-- Neither column had a CHECK. Every server resolver (collect-deposit,
-- client-portal, send-quote-email, stripe-webhook) and every client reader
-- but one treats deposit_type as `=== 'percent' ? percent : flat`. The one
-- exception was QuoteDetail's line-item editor seed, which read
-- `=== 'flat' ? flat : percent` -- and prod holds one legacy row with
-- deposit_type = 'fixed' (deposit_value 150 against a $500 quote, with
-- $150.00 recorded as paid: it meant flat). Duplicating that quote and opening
-- the editor would have re-saved it as percent, and 150% of $500 capped to
-- $500 -- a "deposit" equal to the whole quote. The reader is fixed in code
-- (QuoteDetail.tsx); this makes the data match and closes the door.
--
-- Vocabulary, from the writers:
--   deposit_type: percent | flat          (QuoteCreate, QuoteDetail, settings)
--   deposit_mode: none | deposit | schedule (QuoteCreate; QuoteDetail writes
--                                          none | deposit)
-- Live values on the day this was written: deposit_type {NULL, 'fixed' x1,
-- 'percent' x1}; deposit_mode {NULL, 'deposit' x2}.
-- ============================================================================

update public.quotes
   set deposit_type = 'flat'
 where deposit_type = 'fixed';

alter table public.quotes
  drop constraint if exists quotes_deposit_type_check;
alter table public.quotes
  add constraint quotes_deposit_type_check
  check (deposit_type is null or deposit_type in ('percent', 'flat'));

alter table public.quotes
  drop constraint if exists quotes_deposit_mode_check;
alter table public.quotes
  add constraint quotes_deposit_mode_check
  check (deposit_mode is null or deposit_mode in ('none', 'deposit', 'schedule'));
