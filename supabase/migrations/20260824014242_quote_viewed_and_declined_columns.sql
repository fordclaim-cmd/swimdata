-- Timestamps for the two quote outcomes that had no way to be recorded.
--
-- quote_status has carried `viewed` and `declined` since the schema was written
-- and NOTHING in the application ever set either one. The consequences were
-- real, not cosmetic:
--
--   viewed   -- an unopened quote and an ignored quote looked identical, so
--              there was no signal for when to follow up.
--   declined -- a customer had no way to say no. The only outcomes were
--              "approved" or silence, and silence reads as "hasn't looked yet",
--              so the office keeps chasing work the customer already declined.
--
-- The sibling columns sent_at / approved_at / converted_at already follow this
-- <status>_at convention; these two were simply never added.
alter table public.quotes
  add column if not exists viewed_at      timestamptz,
  add column if not exists declined_at    timestamptz,
  add column if not exists decline_reason text;

comment on column public.quotes.viewed_at is
  'First time the customer opened this quote in the client portal.';
comment on column public.quotes.declined_at is
  'When the customer declined. Set only from a non-terminal status.';
comment on column public.quotes.decline_reason is
  'Optional free text from the customer, capped at 500 chars by the portal.';

-- Follow-up queues ("sent but never opened", "opened days ago, no answer") scan
-- these directly, and both are highly selective.
create index if not exists quotes_viewed_at_idx
  on public.quotes (company_id, viewed_at) where viewed_at is not null;
create index if not exists quotes_declined_at_idx
  on public.quotes (company_id, declined_at) where declined_at is not null;;
