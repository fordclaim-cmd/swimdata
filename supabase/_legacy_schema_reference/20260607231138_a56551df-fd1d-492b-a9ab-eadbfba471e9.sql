
-- Helper: can the current user access this location?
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
      SELECT 1 FROM public.locations l
      WHERE l.id = _loc_id AND l.assigned_agent_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.visits v
      WHERE v.location_id = _loc_id AND v.agent_id = auth.uid()
    );
$$;

GRANT EXECUTE ON FUNCTION public.can_access_location(uuid) TO authenticated;

-- locations
DROP POLICY IF EXISTS "Authenticated users can view locations" ON public.locations;
CREATE POLICY "Authenticated users can view locations"
  ON public.locations FOR SELECT
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.has_role(auth.uid(), 'manager'::app_role)
    OR assigned_agent_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.visits v WHERE v.location_id = locations.id AND v.agent_id = auth.uid())
  );

-- location_photos
DROP POLICY IF EXISTS "Users can view assigned or admin photos" ON public.location_photos;
CREATE POLICY "Users can view assigned or admin photos"
  ON public.location_photos FOR SELECT
  TO authenticated
  USING (public.can_access_location(location_id));

DROP POLICY IF EXISTS "Agents can insert assigned photos" ON public.location_photos;
CREATE POLICY "Agents can insert assigned photos"
  ON public.location_photos FOR INSERT
  TO authenticated
  WITH CHECK (public.can_access_location(location_id));

-- equipment
DROP POLICY IF EXISTS "Users can view assigned or admin equipment" ON public.equipment;
CREATE POLICY "Users can view assigned or admin equipment"
  ON public.equipment FOR SELECT
  TO authenticated
  USING (public.can_access_location(location_id));

DROP POLICY IF EXISTS "Agents can insert assigned equipment" ON public.equipment;
CREATE POLICY "Agents can insert assigned equipment"
  ON public.equipment FOR INSERT
  TO authenticated
  WITH CHECK (public.can_access_location(location_id));

DROP POLICY IF EXISTS "Agents can update assigned equipment" ON public.equipment;
CREATE POLICY "Agents can update assigned equipment"
  ON public.equipment FOR UPDATE
  TO authenticated
  USING (public.can_access_location(location_id));

-- pool_guides
DROP POLICY IF EXISTS "Users can view assigned or admin pool guides" ON public.pool_guides;
CREATE POLICY "Users can view assigned or admin pool guides"
  ON public.pool_guides FOR SELECT
  TO authenticated
  USING (public.can_access_location(location_id));

-- guide_media
DROP POLICY IF EXISTS "Users can view assigned or admin guide media" ON public.guide_media;
CREATE POLICY "Users can view assigned or admin guide media"
  ON public.guide_media FOR SELECT
  TO authenticated
  USING (public.can_access_location(location_id));

-- chemical_readings
DROP POLICY IF EXISTS "Users can view assigned or admin readings" ON public.chemical_readings;
CREATE POLICY "Users can view assigned or admin readings"
  ON public.chemical_readings FOR SELECT
  TO authenticated
  USING (public.can_access_location(location_id));

DROP POLICY IF EXISTS "Agents can insert assigned readings" ON public.chemical_readings;
CREATE POLICY "Agents can insert assigned readings"
  ON public.chemical_readings FOR INSERT
  TO authenticated
  WITH CHECK (public.can_access_location(location_id));

-- checklist_templates
DROP POLICY IF EXISTS "Users can view accessible templates" ON public.checklist_templates;
CREATE POLICY "Users can view accessible templates"
  ON public.checklist_templates FOR SELECT
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.has_role(auth.uid(), 'manager'::app_role)
    OR is_global = true
    OR location_id IS NULL
    OR created_by = auth.uid()
    OR public.can_access_location(location_id)
  );
