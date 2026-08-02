
-- ============================================================
-- 1. DOCUMENT SETTINGS: Restrict to admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view document settings" ON public.document_settings;
CREATE POLICY "Admins and managers can view document settings"
  ON public.document_settings FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- ============================================================
-- 2. JOB TEAM MEMBERS: Restrict to own jobs + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated users can view job team members" ON public.job_team_members;
CREATE POLICY "Users can view relevant job team members"
  ON public.job_team_members FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR agent_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.job_team_members jtm2
      WHERE jtm2.job_id = job_team_members.job_id AND jtm2.agent_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.jobs j
      WHERE j.id = job_team_members.job_id AND j.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 3. CHECKLIST TEMPLATES: Restrict to assigned locations + global
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view templates" ON public.checklist_templates;
CREATE POLICY "Users can view accessible templates"
  ON public.checklist_templates FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR is_global = true
    OR location_id IS NULL
    OR created_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id = checklist_templates.location_id AND l.assigned_agent_id = auth.uid()
    )
  );

-- ============================================================
-- 4. CHECKLIST ITEMS: Restrict via template access
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view items" ON public.checklist_items;
CREATE POLICY "Users can view accessible checklist items"
  ON public.checklist_items FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.checklist_templates ct
      WHERE ct.id = checklist_items.template_id
        AND (ct.is_global = true OR ct.location_id IS NULL OR ct.created_by = auth.uid()
          OR EXISTS (SELECT 1 FROM public.locations l WHERE l.id = ct.location_id AND l.assigned_agent_id = auth.uid()))
    )
  );

-- ============================================================
-- 5. STORAGE: Harden location-photos SELECT
-- ============================================================
DROP POLICY IF EXISTS "Anyone can read location photos" ON storage.objects;
CREATE POLICY "Users can read assigned location photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'location-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = (storage.foldername(name))[1]
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 6. STORAGE: Harden location-photos INSERT
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can upload location photos" ON storage.objects;
CREATE POLICY "Users can upload assigned location photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'location-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = (storage.foldername(name))[1]
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 7. STORAGE: Harden guide-media SELECT
-- ============================================================
DROP POLICY IF EXISTS "Anyone can view guide media" ON storage.objects;
CREATE POLICY "Users can read assigned guide media"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'guide-media'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = (storage.foldername(name))[1]
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 8. STORAGE: Harden guide-media INSERT
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can upload guide media" ON storage.objects;
CREATE POLICY "Users can upload assigned guide media"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'guide-media'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = (storage.foldername(name))[1]
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 9. STORAGE: Harden visit-photos SELECT
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view visit photos" ON storage.objects;
CREATE POLICY "Users can read assigned visit photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = (storage.foldername(name))[1]
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 10. STORAGE: Harden visit-photos INSERT
-- ============================================================
DROP POLICY IF EXISTS "Authenticated users can upload visit photos" ON storage.objects;
CREATE POLICY "Users can upload assigned visit photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = (storage.foldername(name))[1]
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 11. STORAGE: Harden task-attachments SELECT
-- ============================================================
DROP POLICY IF EXISTS "Anyone can view task attachments" ON storage.objects;
CREATE POLICY "Users can read accessible task attachments"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'task-attachments'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR (storage.foldername(name))[1] = 'receipts'
      OR EXISTS (
        SELECT 1 FROM public.tasks t
        WHERE t.id::text = (storage.foldername(name))[1]
          AND (t.assigned_to = auth.uid() OR t.created_by = auth.uid())
      )
    )
  );

-- ============================================================
-- 12. STORAGE: Harden task-attachments INSERT
-- ============================================================
DROP POLICY IF EXISTS "Authenticated users can upload task attachments" ON storage.objects;
CREATE POLICY "Users can upload accessible task attachments"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'task-attachments'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR (storage.foldername(name))[1] = 'receipts'
      OR EXISTS (
        SELECT 1 FROM public.tasks t
        WHERE t.id::text = (storage.foldername(name))[1]
          AND (t.assigned_to = auth.uid() OR t.created_by = auth.uid())
      )
    )
  );

-- ============================================================
-- 13. STORAGE: Harden quote-images (admin/manager only)
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view quote images" ON storage.objects;
CREATE POLICY "Admins and managers can view quote images"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'quote-images'
    AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  );

DROP POLICY IF EXISTS "Authenticated users can upload quote images" ON storage.objects;
CREATE POLICY "Admins and managers can upload quote images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'quote-images'
    AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  );

DROP POLICY IF EXISTS "Authenticated users can delete quote images" ON storage.objects;
CREATE POLICY "Admins and managers can delete quote images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'quote-images'
    AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  );
