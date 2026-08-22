ALTER TABLE public.location_photos ALTER COLUMN location_id DROP NOT NULL;

DROP POLICY IF EXISTS "Agents can insert assigned photos" ON public.location_photos;
CREATE POLICY "Agents can insert assigned photos"
ON public.location_photos FOR INSERT TO authenticated
WITH CHECK (
  (location_id IS NOT NULL AND can_access_location(location_id))
  OR (location_id IS NULL AND uploaded_by = auth.uid())
);

DROP POLICY IF EXISTS "Users can view assigned or admin photos" ON public.location_photos;
CREATE POLICY "Users can view assigned or admin photos"
ON public.location_photos FOR SELECT TO authenticated
USING (
  (location_id IS NOT NULL AND can_access_location(location_id))
  OR (location_id IS NULL AND uploaded_by = auth.uid())
);

DROP POLICY IF EXISTS "Agents can update own photos" ON public.location_photos;
CREATE POLICY "Agents can update own photos"
ON public.location_photos FOR UPDATE TO authenticated
USING (uploaded_by = auth.uid() AND (location_id IS NULL OR can_access_location(location_id)))
WITH CHECK (uploaded_by = auth.uid() AND (location_id IS NULL OR can_access_location(location_id)));

DROP POLICY IF EXISTS "Agents can delete own photos" ON public.location_photos;
CREATE POLICY "Agents can delete own photos"
ON public.location_photos FOR DELETE TO authenticated
USING (uploaded_by = auth.uid() AND (location_id IS NULL OR can_access_location(location_id)));