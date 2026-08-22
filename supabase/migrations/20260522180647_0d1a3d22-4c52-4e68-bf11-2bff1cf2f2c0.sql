
-- Backfill new role for the two previously hardcoded users
INSERT INTO public.user_roles (user_id, role) VALUES
  ('a2533302-a49f-4d60-b154-0aff0c37c95e', 'training_editor'),
  ('7a6c5a1a-6b52-4449-ba9d-0b4de5f31fd3', 'training_editor')
ON CONFLICT (user_id, role) DO NOTHING;

-- Replace hardcoded UUIDs with role check
CREATE OR REPLACE FUNCTION public.can_edit_training(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    public.has_role(_user_id, 'admin'::app_role)
    OR public.has_role(_user_id, 'training_editor'::app_role);
$function$;

REVOKE EXECUTE ON FUNCTION public.can_edit_training(uuid) FROM anon, authenticated, public;

-- Storage: allow admins to delete training-certificates
CREATE POLICY "Admins can delete training certificates"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'training-certificates'
  AND public.has_role(auth.uid(), 'admin'::app_role)
);
