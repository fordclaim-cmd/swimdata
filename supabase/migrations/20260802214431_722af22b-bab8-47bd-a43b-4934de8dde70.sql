ALTER TABLE public.requests ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE public.location_photos ADD COLUMN IF NOT EXISTS request_id uuid REFERENCES public.requests(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_location_photos_request_id ON public.location_photos(request_id);