-- Refunds had nowhere to land. Both refund paths in manage-invoices wrote
-- 'refunded' / 'partially_refunded' to invoices.status, but invoice_status has
-- never had those labels, so every write failed with 22P02 -- loudly on the
-- manual path, silently on the Stripe path, where money left the business and
-- the invoice went on reading 'paid'.
--
-- payment_status already carries exactly this pair, so the ledger side of a
-- refund has always been expressible; only the invoice side was missing. These
-- two labels close that gap and match what the code has always intended.
ALTER TYPE public.invoice_status ADD VALUE IF NOT EXISTS 'refunded';
ALTER TYPE public.invoice_status ADD VALUE IF NOT EXISTS 'partially_refunded';
