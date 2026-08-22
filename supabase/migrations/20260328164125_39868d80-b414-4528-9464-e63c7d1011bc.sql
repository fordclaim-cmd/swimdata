
-- Add sequential invoice number
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS invoice_number serial;

-- Create index for fast lookups
CREATE INDEX IF NOT EXISTS idx_invoices_invoice_number ON public.invoices(invoice_number);
