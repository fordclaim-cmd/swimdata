
-- Add new text fields to pool_guides
ALTER TABLE public.pool_guides
  ADD COLUMN pool_type_notes text,
  ADD COLUMN unique_items text,
  ADD COLUMN tech_notes text,
  ADD COLUMN instructions text;

-- Create guide_media table for photos/videos/audio
CREATE TABLE public.guide_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guide_id uuid REFERENCES public.pool_guides(id) ON DELETE CASCADE NOT NULL,
  location_id uuid REFERENCES public.locations(id) ON DELETE CASCADE NOT NULL,
  media_url text NOT NULL,
  media_type text NOT NULL DEFAULT 'photo',
  caption text,
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.guide_media ENABLE ROW LEVEL SECURITY;

-- Admins full access
CREATE POLICY "Admins can manage guide media"
  ON public.guide_media FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- All authenticated can view
CREATE POLICY "Authenticated can view guide media"
  ON public.guide_media FOR SELECT TO authenticated
  USING (true);

-- Create storage bucket for guide media
INSERT INTO storage.buckets (id, name, public) VALUES ('guide-media', 'guide-media', true)
ON CONFLICT (id) DO NOTHING;

-- Storage policies
CREATE POLICY "Authenticated can upload guide media"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'guide-media');

CREATE POLICY "Anyone can view guide media"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'guide-media');

CREATE POLICY "Admins can delete guide media"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'guide-media' AND has_role(auth.uid(), 'admin'::app_role));
