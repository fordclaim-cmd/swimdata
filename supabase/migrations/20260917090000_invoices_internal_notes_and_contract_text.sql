-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Two nullable text columns on invoices (a money table); the automated apply
-- was not attempted for that reason. Apply with `supabase db push`, or paste
-- into the SQL editor. Re-runnable. READ THE MANDATORY ORDER BELOW FIRST.
--
-- ============================================================================
-- invoices.internal_notes AND invoices.contract_text
--
-- WHAT WAS WRONG
--   IP-14. The invoice form labels a box "Internal notes will only be seen by
--   your team" and saved it into invoices.notes. invoices.notes is printed on
--   the invoice (InvoiceDetail), shown in View as Client, and returned to the
--   homeowner by client-portal get_invoice, which read the invoice with
--   select("*") under the service role. Gate codes and "dog bites" notes
--   reached customers.
--
--   IP-18. The form's Client message and Contract / Disclaimer boxes were
--   never sent. Every invoice printed the company default disclaimer
--   (document_settings.invoice_contract_disclaimer) whatever the office typed,
--   and there was no column to keep a per-invoice contract in.
--
-- THE FIX
--   invoices.notes stays the customer-facing message. stripe-webhook, the
--   portal's held-payment notice and the deposit writers put customer-visible
--   lines there on purpose, so making it private would hide them.
--   internal_notes is the office's box. contract_text is the invoice's own
--   contract: NULL follows the company default (every existing row, and every
--   invoice whose box the office did not change), '' means none.
--
--   No grants to add: anon holds table-level SELECT (RLS gives it no rows) and
--   authenticated holds SELECT, INSERT, UPDATE and DELETE on invoices, which
--   cover new columns. The row policies, the triggers (set_company_id,
--   touch_updated_at, zz_assign_document_number) and the absence of dependent
--   views were checked on 2026-09-17. Dry run on production inside a
--   transaction that raised and rolled back: both columns text, nullable,
--   SELECT/INSERT/UPDATE for authenticated.
--
--   Technicians can read internal_notes through REST, exactly as they can read
--   quotes.internal_notes today. Unchanged by this.
--
-- MANDATORY ORDER
--   1. Deploy client-portal with the explicit get_invoice column list. DO NOT
--      apply this migration while the deployed client-portal still reads
--      invoices with select("*, invoice_line_items(*)"): every homeowner's
--      get_invoice response would then carry internal_notes in its JSON.
--      Check with get_edge_function that the live source has no
--      `select("*, invoice_line_items(*)")`.
--   2. Apply this migration.
--   3. Deploy manage-invoices.
--   4. Push the frontend.
--   Steps 3 and 4 tolerate each other and this migration in either order:
--   manage-invoices probes for the columns (42703) and refuses only a typed
--   internal note while they are missing, and InvoiceCreate warns when a save
--   response does not report note_columns. Step 1 before step 2 is the one
--   that is not optional.
--
-- `npm run schema:oracle:check` reports src/integrations/supabase/types.ts
-- ahead of production until this is applied.
-- ============================================================================

alter table public.invoices
  add column if not exists internal_notes text,
  add column if not exists contract_text text;

comment on column public.invoices.internal_notes is
  'Office only. Never selected by client-portal, never printed, never in the client preview.';
comment on column public.invoices.contract_text is
  'Contract / disclaimer the office set on this invoice. NULL = follow the company default (document_settings.invoice_contract_disclaimer); empty string = none.';

notify pgrst, 'reload schema';
