
-- Add UPDATE policies for all private storage buckets

-- visit-photos: admins or assigned agents can update
CREATE POLICY "Users can update assigned visit photos"
ON storage.objects FOR UPDATE TO authenticated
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

-- location-photos: admins or assigned agents can update
CREATE POLICY "Users can update assigned location photos"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'location-photos'
  AND (
    has_role(auth.uid(), 'admin'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id::text = split_part(objects.name, '/', 1)
        AND l.assigned_agent_id = auth.uid()
    )
  )
);

-- guide-media: admins, managers, or assigned agents can update
CREATE POLICY "Users can update assigned guide media"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'guide-media'
  AND (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.locations l
      WHERE l.id::text = split_part(objects.name, '/', 1)
        AND l.assigned_agent_id = auth.uid()
    )
  )
);

-- task-attachments: admins, managers, or task owner can update
CREATE POLICY "Users can update accessible task attachments"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'task-attachments'
  AND (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.tasks t
      WHERE t.id::text = split_part(objects.name, '/', 1)
        AND (t.assigned_to = auth.uid() OR t.created_by = auth.uid())
    )
  )
);

-- quote-images: admins and managers can update
CREATE POLICY "Admins and managers can update quote images"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'quote-images'
  AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
);
