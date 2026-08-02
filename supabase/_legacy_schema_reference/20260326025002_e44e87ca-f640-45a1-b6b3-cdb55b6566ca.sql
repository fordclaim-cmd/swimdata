-- Add image_url to quote_line_items for line item images
ALTER TABLE public.quote_line_items ADD COLUMN IF NOT EXISTS image_url text;

-- Add contract/disclaimer text to quotes
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS contract_text text;

-- Create storage bucket for quote line item images
INSERT INTO storage.buckets (id, name, public) VALUES ('quote-images', 'quote-images', true)
ON CONFLICT (id) DO NOTHING;

-- RLS: authenticated users can upload to quote-images
CREATE POLICY "Authenticated users can upload quote images"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'quote-images');

-- RLS: anyone can view quote images (public bucket)
CREATE POLICY "Anyone can view quote images"
ON storage.objects FOR SELECT TO public
USING (bucket_id = 'quote-images');

-- RLS: authenticated users can delete their own quote images
CREATE POLICY "Authenticated users can delete quote images"
ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'quote-images');