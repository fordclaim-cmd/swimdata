-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-02.
-- A two-row data fix on a money table; the automated apply was not attempted
-- for that reason. Apply with `supabase db push`, or paste into the SQL
-- editor. Re-runnable: the WHERE finds nothing the second time.
--
-- ============================================================================
-- invoices.subtotal_cents: BACKFILL THE ROWS NO WRITER EVER SET
--
-- invoices carries amount_due, subtotal_cents + tax_cents, and the sum of its
-- line items as three uncoordinated statements of one total. No trigger
-- reconciles them and subtotal_cents is a plain NOT NULL DEFAULT 0 column,
-- so the three service-role writers that never named it -- collect-deposit,
-- client-portal's deposit capture, generate-recurring-invoices -- left it at
-- 0 on every invoice they created. Nothing reads the column today; the first
-- report or export that sums it (it is in the generated types and looks
-- authoritative) would understate revenue by every deposit invoice.
--
-- The three writers now set subtotal_cents = amount_due at insert (their
-- invoices carry no tax). This backfills the rows they wrote before that: on
-- the day this was written, two post-baseline rows (#88 and #1412).
-- ============================================================================

update public.invoices
   set subtotal_cents = amount_due - tax_cents
 where subtotal_cents = 0
   and amount_due > 0
   and amount_due - tax_cents > 0;

do $$
declare
  n int;
begin
  select count(*) into n
    from public.invoices
   where amount_due > 0
     and subtotal_cents + tax_cents <> amount_due;
  if n > 0 then
    raise notice 'invoices: % rows still have amount_due <> subtotal_cents + tax_cents (line-item totals differ from the header; left alone)', n;
  end if;
end $$;
