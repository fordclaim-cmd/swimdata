
-- Add a SELECT-only "Reporters can read" policy to every table in public schema
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname AS tablename
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relrowsecurity = true
  LOOP
    -- Drop if exists, then create
    EXECUTE format('DROP POLICY IF EXISTS "Reporters can read all" ON public.%I', r.tablename);
    EXECUTE format(
      'CREATE POLICY "Reporters can read all" ON public.%I FOR SELECT TO authenticated USING (public.has_role(auth.uid(), ''reporter''::app_role))',
      r.tablename
    );
  END LOOP;
END$$;

-- Assign reporter role to bot and remove agent role
INSERT INTO public.user_roles (user_id, role)
VALUES ('c3cc22ee-913b-463d-a6f7-6298320903d6', 'reporter')
ON CONFLICT (user_id, role) DO NOTHING;

DELETE FROM public.user_roles
WHERE user_id = 'c3cc22ee-913b-463d-a6f7-6298320903d6'
  AND role <> 'reporter';
