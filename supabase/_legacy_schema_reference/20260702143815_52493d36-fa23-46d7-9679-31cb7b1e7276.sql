DROP POLICY IF EXISTS "Admins can manage company branding" ON storage.objects;
CREATE POLICY "Admins can manage company branding"
  ON storage.objects
  FOR ALL
  TO authenticated
  USING (bucket_id = 'company-branding' AND public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (bucket_id = 'company-branding' AND public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Authenticated can read company branding" ON storage.objects;
CREATE POLICY "Authenticated can read company branding"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'company-branding');