
ALTER TABLE public.visits ADD COLUMN job_id uuid REFERENCES public.jobs(id) ON DELETE SET NULL;
CREATE INDEX idx_visits_job_id ON public.visits(job_id);
