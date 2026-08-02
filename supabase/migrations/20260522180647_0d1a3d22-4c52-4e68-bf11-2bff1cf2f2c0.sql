
-- (role backfill for specific users removed: tenant-specific data, not schema)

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
