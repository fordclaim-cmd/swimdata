
ALTER TABLE public.location_photos ADD COLUMN visit_id uuid REFERENCES public.visits(id) ON DELETE SET NULL;
CREATE INDEX idx_location_photos_visit_id ON public.location_photos (visit_id);
