
ALTER TABLE public.customers 
  ADD COLUMN IF NOT EXISTS lead_source text,
  ADD COLUMN IF NOT EXISTS lead_pipeline_status text NOT NULL DEFAULT 'lead';

COMMENT ON COLUMN public.customers.lead_pipeline_status IS 'Kanban pipeline stage: lead, assigned, scheduled, closed';
