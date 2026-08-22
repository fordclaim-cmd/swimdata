UPDATE public.customers
SET lead_pipeline_status = 'lead'
WHERE status = 'lead'
  AND lead_pipeline_status NOT IN ('lead', 'contacted', 'scheduled', 'invoice_sent');