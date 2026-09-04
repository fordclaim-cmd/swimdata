-- Columns for the last two dead statuses, plus the audit fields that already
-- existed and were never populated.
--
-- invoices.written_off_at, voided_at and void_reason have all been present from
-- the start and NOTHING has ever written any of them: voiding an invoice
-- recorded neither when nor why. In a money system that is the difference
-- between an audit trail and a shrug.
--
-- WRITE-OFF IS NOT VOID, and conflating them loses real money history:
--   void      the invoice should never have existed (duplicate, billing error).
--             It leaves accounts receivable as though it was never raised.
--   bad_debt  the invoice was legitimate and will not be collected. It STAYS in
--             the history as a loss, which is what makes it deductible and what
--             makes collection-rate reporting honest.
alter table public.invoices
  add column if not exists write_off_reason text,
  add column if not exists written_off_by   uuid references auth.users(id) on delete set null,
  add column if not exists voided_by        uuid references auth.users(id) on delete set null;

comment on column public.invoices.written_off_at is
  'When this invoice was written off as uncollectible. Status is bad_debt.';
comment on column public.invoices.write_off_reason is
  'Why it was written off. Required by the API -- an unexplained write-off is a hole in the books.';

-- requests.triaged: the step between "a customer asked" and "we committed to
-- doing it". Nothing set it, so requests jumped straight from new to converted
-- and there was no queue of "seen, not yet actioned".
alter table public.requests
  add column if not exists triaged_at timestamptz,
  add column if not exists triaged_by uuid references auth.users(id) on delete set null;

comment on column public.requests.triaged_at is
  'When someone reviewed this request and set its priority/assignee.';

-- The two queues these enable: uncollected write-offs for reporting, and
-- untriaged requests for the intake list. Both highly selective.
create index if not exists invoices_written_off_idx
  on public.invoices (company_id, written_off_at) where written_off_at is not null;
create index if not exists requests_untriaged_idx
  on public.requests (company_id, created_at) where triaged_at is null;;
