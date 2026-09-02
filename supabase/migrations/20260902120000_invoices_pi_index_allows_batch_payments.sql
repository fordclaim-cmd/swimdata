-- NOT YET APPLIED TO PRODUCTION. Written 2026-09-02; applying it was blocked
-- because it drops a unique index on a money table, which is the right thing
-- to stop and look at. Apply with `supabase db push` or via the SQL editor at
-- https://supabase.com/dashboard/project/nehptsmfefgekpbjflqg/sql once read.
--
-- invoices_stripe_pi_uk is UNIQUE (company_id, stripe_payment_intent_id).
-- That encodes "one PaymentIntent credits at most one invoice", and the
-- Collect Payment screen deliberately breaks it: tick two invoices, pay once,
-- and manage-invoices confirms ONE PaymentIntent for the batch, then stamps
-- its id on every invoice it credits. The second UPDATE raises 23505 -- after
-- the card has been charged -- so the office sees a 500, invoice A is
-- credited, invoice B is not, and a retry re-runs the balance check against a
-- half-booked batch. The Checkout road does the same and, worse, still
-- inserted B's payments row after the credit failed, so the cash ledger said
-- B was paid while B's balance was unchanged. (That half is fixed in code in
-- the same commit; it does not need this migration.) Zero multi-invoice
-- batches exist in production, which is consistent with the path never having
-- succeeded.
--
-- Uniqueness here was never what kept a PaymentIntent from crediting the same
-- invoice twice. That is done per row by the compare-and-set on the invoice's
-- own prior stripe_payment_intent_id (webhook and portal), by the
-- stripe_webhook_events dedup claim, and by the Stripe idempotency key the
-- batch intent is created under. Every one of the fourteen readers that look
-- an invoice up by PaymentIntent keeps working; the index just stops
-- forbidding a legitimate many-to-one.
--
-- Known limitation that becomes visible rather than caused: the refund and
-- dispute handlers in stripe-webhook look the invoice up by PaymentIntent with
-- .limit(1), so on a batch they act on ONE invoice of the set. That was true
-- before (the batch could not exist) and is tracked as a separate finding.

drop index if exists public.invoices_stripe_pi_uk;

create index if not exists invoices_stripe_pi_idx
  on public.invoices (company_id, stripe_payment_intent_id)
  where stripe_payment_intent_id is not null;

comment on index public.invoices_stripe_pi_idx is
  'Lookup index, deliberately NOT unique: one PaymentIntent may credit several invoices (batch Collect Payment). Per-invoice idempotency lives in the compare-and-set on the row and in payments(invoice_id, stripe_payment_intent_id).';
