CREATE TABLE public.short_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  target_url text NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.short_links IS 'Public URL shortener/redirect store for SMS and shareable links.';

GRANT SELECT ON public.short_links TO anon, authenticated;
GRANT ALL ON public.short_links TO service_role;

ALTER TABLE public.short_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public redirects can read any short link"
  ON public.short_links
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE TRIGGER short_links_stamp_actor
  BEFORE INSERT OR UPDATE ON public.short_links
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_stamp_actor();