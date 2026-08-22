
-- ============================================================
-- 1. COMPANY SETTINGS: Restrict SELECT to admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view company settings" ON public.company_settings;
CREATE POLICY "Admins and managers can view company settings"
  ON public.company_settings FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- ============================================================
-- 2. AUTOMATION ENROLLMENTS: Restrict SELECT to admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view enrollments" ON public.automation_enrollments;
CREATE POLICY "Admins and managers can view enrollments"
  ON public.automation_enrollments FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- ============================================================
-- 3. AUTOMATION SEQUENCES: Restrict SELECT to admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view sequences" ON public.automation_sequences;
CREATE POLICY "Admins and managers can view sequences"
  ON public.automation_sequences FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- ============================================================
-- 4. AUTOMATION STEPS: Restrict SELECT to admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view steps" ON public.automation_steps;
CREATE POLICY "Admins and managers can view steps"
  ON public.automation_steps FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- ============================================================
-- 5. CHEMICAL READINGS: Restrict SELECT to assigned agent + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view readings" ON public.chemical_readings;
CREATE POLICY "Users can view assigned or admin readings"
  ON public.chemical_readings FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = chemical_readings.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 6. EQUIPMENT: Restrict SELECT to assigned agent + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view equipment" ON public.equipment;
CREATE POLICY "Users can view assigned or admin equipment"
  ON public.equipment FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = equipment.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 7. LOCATION PHOTOS: Restrict SELECT to assigned agent + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view photos" ON public.location_photos;
CREATE POLICY "Users can view assigned or admin photos"
  ON public.location_photos FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = location_photos.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 8. POOL GUIDES: Restrict SELECT to assigned agent + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view pool guides" ON public.pool_guides;
CREATE POLICY "Users can view assigned or admin pool guides"
  ON public.pool_guides FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = pool_guides.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 9. GUIDE MEDIA: Restrict SELECT to assigned agent + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view guide media" ON public.guide_media;
CREATE POLICY "Users can view assigned or admin guide media"
  ON public.guide_media FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = guide_media.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 10. RECOMMENDED UPGRADES: Restrict SELECT to assigned agent + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view upgrades" ON public.recommended_upgrades;
CREATE POLICY "Users can view assigned or admin upgrades"
  ON public.recommended_upgrades FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = recommended_upgrades.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 11. EXPENSES: Restrict SELECT to owner + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated users can view expenses" ON public.expenses;
CREATE POLICY "Users can view own or admin expenses"
  ON public.expenses FOR SELECT TO authenticated
  USING (
    entered_by = auth.uid()
    OR has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
  );

-- ============================================================
-- 12. STORAGE: Make buckets private
-- ============================================================
UPDATE storage.buckets SET public = false WHERE id IN ('visit-photos', 'quote-images', 'location-photos', 'guide-media', 'task-attachments');

-- ============================================================
-- 13. STORAGE POLICIES: Fix public SELECT to authenticated
-- ============================================================
-- visit-photos: change from public to authenticated
DROP POLICY IF EXISTS "Anyone can view visit photos" ON storage.objects;
CREATE POLICY "Authenticated can view visit photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'visit-photos');

-- quote-images: change from public to authenticated
DROP POLICY IF EXISTS "Anyone can view quote images" ON storage.objects;
CREATE POLICY "Authenticated can view quote images"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'quote-images');
