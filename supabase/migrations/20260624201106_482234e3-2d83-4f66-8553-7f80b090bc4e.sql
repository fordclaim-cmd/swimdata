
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

-- (reporter-role assignment for a specific user removed: tenant-specific data)
-- NOTE: the blanket "Reporters can read all" policy above is a known design
-- flaw (it ORs SELECT onto every RLS table, including portal tokens and
-- employee records). Do NOT carry it into the new baseline schema.
