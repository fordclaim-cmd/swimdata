ALTER TABLE public.location_photos
  ADD COLUMN job_id uuid NULL REFERENCES public.jobs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_location_photos_job_id
  ON public.location_photos(job_id)
  WHERE job_id IS NOT NULL;