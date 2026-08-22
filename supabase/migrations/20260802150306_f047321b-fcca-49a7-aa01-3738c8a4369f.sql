
-- Technicians can correct their own photo tags and remove their own photos
CREATE POLICY "Agents can update own photos"
ON public.location_photos FOR UPDATE TO authenticated
USING (uploaded_by = auth.uid() AND public.can_access_location(location_id))
WITH CHECK (uploaded_by = auth.uid() AND public.can_access_location(location_id));

CREATE POLICY "Agents can delete own photos"
ON public.location_photos FOR DELETE TO authenticated
USING (uploaded_by = auth.uid() AND public.can_access_location(location_id));

-- Technicians can correct or remove their own chemical readings
CREATE POLICY "Agents can update own readings"
ON public.chemical_readings FOR UPDATE TO authenticated
USING (recorded_by = auth.uid() AND public.can_access_location(location_id))
WITH CHECK (recorded_by = auth.uid() AND public.can_access_location(location_id));

CREATE POLICY "Agents can delete own readings"
ON public.chemical_readings FOR DELETE TO authenticated
USING (recorded_by = auth.uid() AND public.can_access_location(location_id));

-- Storage: let a technician delete a location photo file they uploaded themselves
CREATE POLICY "Agents can delete own location photo files"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'location-photos'
  AND owner = auth.uid()
  AND public.can_access_location((split_part(name, '/', 1))::uuid)
);
