ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS quote_id uuid REFERENCES public.quotes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tax_rate numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_amount integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS invoices_quote_id_idx ON public.invoices(quote_id);

-- Backfill quote_id from the legacy description text match
UPDATE public.invoices i
SET quote_id = q.id
FROM public.quotes q
WHERE i.quote_id IS NULL
  AND i.description ILIKE '%Deposit for Quote%' || upper(substring(q.id::text, 1, 8)) || '%';

-- Backfill quote_id via the job link where available
UPDATE public.invoices i
SET quote_id = j.quote_id
FROM public.jobs j
WHERE i.quote_id IS NULL
  AND i.job_id = j.id
  AND j.quote_id IS NOT NULL;