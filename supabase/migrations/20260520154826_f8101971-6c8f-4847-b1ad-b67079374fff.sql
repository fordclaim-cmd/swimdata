
-- Performance: wrap bare `auth.uid()` references in RLS policies inside a
-- subquery `(SELECT auth.uid())` so Postgres evaluates the user id ONCE
-- per query instead of ONCE per row. Logic is unchanged.

DO $mig$
DECLARE
  r record;
  new_qual text;
  new_check text;
  cmd_clause text;
  roles_clause text;
  using_clause text;
  check_clause text;
  permissive_clause text;
  sql text;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (
        (qual IS NOT NULL AND qual ~ 'auth\.uid\(\)'
           AND qual !~ '\(\s*SELECT\s+auth\.uid\(\)\s*\)')
        OR
        (with_check IS NOT NULL AND with_check ~ 'auth\.uid\(\)'
           AND with_check !~ '\(\s*SELECT\s+auth\.uid\(\)\s*\)')
      )
  LOOP
    -- Replace bare auth.uid() with (SELECT auth.uid()) but skip ones already wrapped.
    new_qual := r.qual;
    new_check := r.with_check;

    IF new_qual IS NOT NULL THEN
      new_qual := regexp_replace(new_qual, '(?<!SELECT\s)auth\.uid\(\)', '(SELECT auth.uid())', 'g');
      -- Cleanup if the regex accidentally double-wrapped something like (SELECT (SELECT auth.uid()))
      new_qual := regexp_replace(new_qual, '\(SELECT\s+\(SELECT\s+auth\.uid\(\)\)\)', '(SELECT auth.uid())', 'g');
    END IF;

    IF new_check IS NOT NULL THEN
      new_check := regexp_replace(new_check, '(?<!SELECT\s)auth\.uid\(\)', '(SELECT auth.uid())', 'g');
      new_check := regexp_replace(new_check, '\(SELECT\s+\(SELECT\s+auth\.uid\(\)\)\)', '(SELECT auth.uid())', 'g');
    END IF;

    cmd_clause := CASE r.cmd
      WHEN 'ALL' THEN 'ALL'
      WHEN 'SELECT' THEN 'SELECT'
      WHEN 'INSERT' THEN 'INSERT'
      WHEN 'UPDATE' THEN 'UPDATE'
      WHEN 'DELETE' THEN 'DELETE'
      ELSE 'ALL'
    END;

    permissive_clause := CASE r.permissive WHEN 'PERMISSIVE' THEN 'AS PERMISSIVE' ELSE 'AS RESTRICTIVE' END;

    -- roles is name[]; render as comma list
    IF r.roles IS NULL OR array_length(r.roles, 1) IS NULL THEN
      roles_clause := 'TO public';
    ELSE
      roles_clause := 'TO ' || array_to_string(r.roles, ', ');
    END IF;

    using_clause := CASE WHEN new_qual IS NOT NULL THEN 'USING (' || new_qual || ')' ELSE '' END;
    check_clause := CASE WHEN new_check IS NOT NULL THEN 'WITH CHECK (' || new_check || ')' ELSE '' END;

    -- Drop & recreate
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);

    sql := format(
      'CREATE POLICY %I ON %I.%I %s FOR %s %s %s %s',
      r.policyname, r.schemaname, r.tablename,
      permissive_clause, cmd_clause, roles_clause, using_clause, check_clause
    );

    EXECUTE sql;
  END LOOP;
END
$mig$;
