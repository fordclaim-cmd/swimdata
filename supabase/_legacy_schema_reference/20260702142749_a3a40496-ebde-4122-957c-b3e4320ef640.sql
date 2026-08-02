-- Batch 4 hardening: updated_at triggers + SECURITY DEFINER lockdown from anon

-- 1. Attach BEFORE UPDATE trigger on every public.* base table that has an
--    `updated_at` column. Idempotent — drops existing standard-named
--    trigger before recreating.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.table_schema, c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND c.column_name = 'updated_at'
      AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_updated_at ON %I.%I;',
                   r.table_schema, r.table_name);
    EXECUTE format(
      'CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();',
      r.table_schema, r.table_name
    );
  END LOOP;
END $$;

-- 2. Revoke EXECUTE from `anon` on SECURITY DEFINER functions that must
--    never be reachable unauthenticated. Reviewed public/pre-auth flows
--    (PublicVisitReport, QuoteApproval, CollectDeposit) — none call these
--    functions directly nor rely on them via RLS on the token-gated
--    tables those flows hit. `authenticated` and `service_role` grants
--    remain intact. citext operator functions are intentionally untouched.
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT n.nspname AS schema_name,
           p.proname AS func_name,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'has_role','has_hr_access','can_access_location','can_edit_training',
        'get_user_partner_company','enqueue_email','delete_email',
        'read_email_batch','move_to_dlq','submit_quiz_attempt',
        'get_quiz_questions_for_learner','merge_customers','materialize_route_visits'
      )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM anon;',
                   f.schema_name, f.func_name, f.args);
  END LOOP;
END $$;