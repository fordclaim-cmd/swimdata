CREATE POLICY "Users can upload own unassigned location photos"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'location-photos' AND split_part(name, '/', 1) = auth.uid()::text);

CREATE POLICY "Users can read own unassigned location photos"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'location-photos'
  AND (
    split_part(name, '/', 1) = auth.uid()::text
    OR has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
  )
);

CREATE POLICY "Users can delete own unassigned location photos"
ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'location-photos' AND split_part(name, '/', 1) = auth.uid()::text);