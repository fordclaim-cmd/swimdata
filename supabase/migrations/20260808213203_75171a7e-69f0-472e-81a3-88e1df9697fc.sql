CREATE POLICY "Users can update own unassigned location photos"
ON storage.objects
FOR UPDATE
TO authenticated
USING (bucket_id = 'location-photos' AND split_part(name, '/', 1) = auth.uid()::text)
WITH CHECK (bucket_id = 'location-photos' AND split_part(name, '/', 1) = auth.uid()::text);