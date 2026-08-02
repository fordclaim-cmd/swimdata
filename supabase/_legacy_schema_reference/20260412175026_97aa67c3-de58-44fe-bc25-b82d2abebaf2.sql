
-- ============================================================
-- 1. FIX: Storage policies with wrong column reference
-- The name column in the USING/WITH CHECK refers to storage.objects.name,
-- not a joined table column. Re-create with explicit table reference.
-- ============================================================

-- location-photos SELECT
DROP POLICY IF EXISTS "Users can read assigned location photos" ON storage.objects;
CREATE POLICY "Users can read assigned location photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'location-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = split_part(storage.objects.name, '/', 1)
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- location-photos INSERT
DROP POLICY IF EXISTS "Users can upload assigned location photos" ON storage.objects;
CREATE POLICY "Users can upload assigned location photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'location-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = split_part(storage.objects.name, '/', 1)
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- guide-media SELECT
DROP POLICY IF EXISTS "Users can read assigned guide media" ON storage.objects;
CREATE POLICY "Users can read assigned guide media"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'guide-media'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = split_part(storage.objects.name, '/', 1)
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- guide-media INSERT
DROP POLICY IF EXISTS "Users can upload assigned guide media" ON storage.objects;
CREATE POLICY "Users can upload assigned guide media"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'guide-media'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = split_part(storage.objects.name, '/', 1)
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- visit-photos SELECT
DROP POLICY IF EXISTS "Users can read assigned visit photos" ON storage.objects;
CREATE POLICY "Users can read assigned visit photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'visit-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = split_part(storage.objects.name, '/', 1)
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- visit-photos INSERT
DROP POLICY IF EXISTS "Users can upload assigned visit photos" ON storage.objects;
CREATE POLICY "Users can upload assigned visit photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'visit-photos'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.id::text = split_part(storage.objects.name, '/', 1)
          AND l.assigned_agent_id = auth.uid()
      )
    )
  );

-- ============================================================
-- 2. FIX: Task-attachments receipts folder - restrict to owner + admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Users can read accessible task attachments" ON storage.objects;
CREATE POLICY "Users can read accessible task attachments"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'task-attachments'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.tasks t
        WHERE t.id::text = split_part(storage.objects.name, '/', 1)
          AND (t.assigned_to = auth.uid() OR t.created_by = auth.uid())
      )
      OR EXISTS (
        SELECT 1 FROM public.expenses e
        WHERE e.entered_by = auth.uid()
          AND e.receipt_url LIKE 'task-attachments/' || storage.objects.name
      )
    )
  );

DROP POLICY IF EXISTS "Users can upload accessible task attachments" ON storage.objects;
CREATE POLICY "Users can upload accessible task attachments"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'task-attachments'
    AND (
      has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
      OR EXISTS (
        SELECT 1 FROM public.tasks t
        WHERE t.id::text = split_part(storage.objects.name, '/', 1)
          AND (t.assigned_to = auth.uid() OR t.created_by = auth.uid())
      )
      OR split_part(storage.objects.name, '/', 1) = 'receipts'
    )
  );

-- ============================================================
-- 3. FIX: Custom field values - restrict to admin/manager
-- ============================================================
DROP POLICY IF EXISTS "Authenticated can view custom field values" ON public.custom_field_values;
CREATE POLICY "Admins and managers can view custom field values"
  ON public.custom_field_values FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

DROP POLICY IF EXISTS "Authenticated can insert custom field values" ON public.custom_field_values;
CREATE POLICY "Admins and managers can insert custom field values"
  ON public.custom_field_values FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

DROP POLICY IF EXISTS "Authenticated can update custom field values" ON public.custom_field_values;
CREATE POLICY "Admins and managers can update custom field values"
  ON public.custom_field_values FOR UPDATE TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));
