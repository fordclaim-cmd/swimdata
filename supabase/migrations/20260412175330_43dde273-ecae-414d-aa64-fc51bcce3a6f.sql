
-- 1. Fix CRITICAL: receipts path in task-attachments open to any authenticated user
-- Drop and recreate the INSERT policy with proper ownership check
DROP POLICY IF EXISTS "Users can upload accessible task attachments" ON storage.objects;

CREATE POLICY "Users can upload accessible task attachments"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'task-attachments'
  AND (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR (EXISTS (
      SELECT 1 FROM public.tasks t
      WHERE t.id::text = split_part(objects.name, '/', 1)
        AND (t.assigned_to = auth.uid() OR t.created_by = auth.uid())
    ))
    OR (
      split_part(objects.name, '/', 1) = 'receipts'
      AND EXISTS (
        SELECT 1 FROM public.expenses e
        WHERE e.id::text = split_part(objects.name, '/', 2)
          AND e.entered_by = auth.uid()
      )
    )
  )
);

-- 2. Managers can view visits
CREATE POLICY "Managers can view visits"
ON public.visits FOR SELECT TO authenticated
USING (has_role(auth.uid(), 'manager'::app_role));

-- 3. Managers can view and update tasks
CREATE POLICY "Managers can view tasks"
ON public.tasks FOR SELECT TO authenticated
USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Managers can update tasks"
ON public.tasks FOR UPDATE TO authenticated
USING (has_role(auth.uid(), 'manager'::app_role));

-- 4. Agents can delete their own visit photos from storage
CREATE POLICY "Agents can delete own visit photos"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'visit-photos'
  AND (
    has_role(auth.uid(), 'admin'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id::text = split_part(objects.name, '/', 1)
        AND l.assigned_agent_id = auth.uid()
    )
  )
);

-- 5. Remove overly permissive legacy recommended_upgrades SELECT
DROP POLICY IF EXISTS "Authenticated users can view recommended upgrades" ON public.recommended_upgrades;
