CREATE OR REPLACE FUNCTION public.can_access_location(_loc_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1
      FROM public.locations l
      WHERE l.id = _loc_id
        AND l.assigned_agent_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.route_assignments ra
      WHERE ra.location_id = _loc_id
        AND ra.agent_id = auth.uid()
        AND coalesce(ra.active, true) = true
    )
    OR EXISTS (
      SELECT 1
      FROM public.visits v
      WHERE v.location_id = _loc_id
        AND v.agent_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.jobs j
      WHERE j.location_id = _loc_id
        AND j.assigned_agent_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.tasks t
      WHERE t.location_id = _loc_id
        AND t.assigned_to = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.requests r
      WHERE r.location_id = _loc_id
        AND r.assigned_to = auth.uid()
    );
$$;

GRANT EXECUTE ON FUNCTION public.can_access_location(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_location(uuid) TO service_role;

DROP POLICY IF EXISTS "Users can read assigned location photos" ON storage.objects;
CREATE POLICY "Users can read assigned location photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'location-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "Users can upload assigned location photos" ON storage.objects;
CREATE POLICY "Users can upload assigned location photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'location-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "Users can update assigned location photos" ON storage.objects;
CREATE POLICY "Users can update assigned location photos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'location-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  )
  WITH CHECK (
    bucket_id = 'location-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "Users can read assigned visit photos" ON storage.objects;
CREATE POLICY "Users can read assigned visit photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "Users can upload assigned visit photos" ON storage.objects;
CREATE POLICY "Users can upload assigned visit photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "Users can update assigned visit photos" ON storage.objects;
CREATE POLICY "Users can update assigned visit photos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  )
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "Agents can delete own visit photos" ON storage.objects;
CREATE POLICY "Agents can delete own visit photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND public.can_access_location(split_part(storage.objects.name, '/', 1)::uuid)
  );