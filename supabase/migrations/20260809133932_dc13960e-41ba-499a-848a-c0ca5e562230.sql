CREATE OR REPLACE FUNCTION public.run_route_trigger_regression_tests()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  results jsonb := '[]'::jsonb;
  v_step text := 'init';
  v_cust uuid;
  v_loc uuid;
  v_agent_a uuid;
  v_agent_b uuid;
  v_ra uuid;
  v_active boolean;
  v_end date;
  v_monthly boolean;
  v_cnt int;
  v_failed int := 0;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only admins can run route trigger regression tests';
  END IF;

  BEGIN
    -- Two technicians that already own routes: guaranteed-valid auth user ids.
    SELECT agent_id INTO v_agent_a FROM public.route_assignments
     WHERE agent_id IS NOT NULL GROUP BY agent_id ORDER BY agent_id LIMIT 1;
    SELECT agent_id INTO v_agent_b FROM public.route_assignments
     WHERE agent_id IS NOT NULL AND agent_id <> v_agent_a
     GROUP BY agent_id ORDER BY agent_id LIMIT 1;
    IF v_agent_a IS NULL OR v_agent_b IS NULL THEN
      RAISE EXCEPTION 'fixture: need at least two technicians with routes';
    END IF;

    INSERT INTO public.customers (name) VALUES ('ztest-trigger-customer') RETURNING id INTO v_cust;

    -- 1. Assigning a tech creates an active stop and promotes to Monthly.
    v_step := 'assign tech -> Monthly + active stop';
    INSERT INTO public.locations (customer_id, name, address, visit_frequency, day_of_week, active, assigned_agent_id)
    VALUES (v_cust, 'ztest-pool-1', '1 Test Way', 'weekly_maintenance', 2, true, v_agent_a)
    RETURNING id INTO v_loc;

    SELECT monthly_service_client INTO v_monthly FROM public.locations WHERE id = v_loc;
    IF v_monthly IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'assigning a tech did not set Monthly (got %)', v_monthly;
    END IF;
    SELECT id INTO v_ra FROM public.route_assignments
     WHERE location_id = v_loc AND COALESCE(active, true) = true;
    IF v_ra IS NULL THEN
      RAISE EXCEPTION 'no active route assignment created for assigned pool';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 2. Unassigning soft-closes the stop, never deletes it.
    v_step := 'unassign tech soft-closes stop (no destructive delete)';
    UPDATE public.locations SET assigned_agent_id = NULL WHERE id = v_loc;
    SELECT count(*) INTO v_cnt FROM public.route_assignments WHERE id = v_ra;
    IF v_cnt <> 1 THEN
      RAISE EXCEPTION 'DESTRUCTIVE DELETE: route assignment row was deleted on unassign';
    END IF;
    SELECT active, end_date INTO v_active, v_end FROM public.route_assignments WHERE id = v_ra;
    IF v_active IS DISTINCT FROM false OR v_end IS NULL THEN
      RAISE EXCEPTION 'stop not soft-closed (active=%, end_date=%)', v_active, v_end;
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 3. Monthly survives tech removal.
    v_step := 'Monthly persists after tech removal';
    SELECT monthly_service_client INTO v_monthly FROM public.locations WHERE id = v_loc;
    IF v_monthly IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Monthly was demoted when the tech was unassigned';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 4. Archiving forces Non-Monthly and closes remaining stops.
    v_step := 'archive -> Non-Monthly and all stops closed';
    UPDATE public.locations SET assigned_agent_id = v_agent_a WHERE id = v_loc;
    UPDATE public.locations SET active = false WHERE id = v_loc;
    SELECT monthly_service_client INTO v_monthly FROM public.locations WHERE id = v_loc;
    IF v_monthly IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'archived pool is still Monthly';
    END IF;
    SELECT count(*) INTO v_cnt FROM public.route_assignments
     WHERE location_id = v_loc AND COALESCE(active, true) = true;
    IF v_cnt <> 0 THEN
      RAISE EXCEPTION 'archived pool still has % active stop(s)', v_cnt;
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 5. Admin override=true beats the archive rule.
    v_step := 'admin override=true keeps archived pool Monthly';
    UPDATE public.locations SET monthly_override = true WHERE id = v_loc;
    UPDATE public.locations SET monthly_service_client = monthly_service_client WHERE id = v_loc;
    SELECT monthly_service_client INTO v_monthly FROM public.locations WHERE id = v_loc;
    IF v_monthly IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'admin override=true did not force Monthly on archived pool';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 6. Admin override=false beats the tech-assignment rule.
    v_step := 'admin override=false blocks auto-Monthly on tech assignment';
    UPDATE public.locations SET active = true, monthly_override = false WHERE id = v_loc;
    UPDATE public.locations SET assigned_agent_id = v_agent_b WHERE id = v_loc;
    SELECT monthly_service_client INTO v_monthly FROM public.locations WHERE id = v_loc;
    IF v_monthly IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'override=false was ignored when a tech was assigned';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 7. Clearing the override restores automatic behaviour.
    v_step := 'clearing override restores automatic Monthly rules';
    UPDATE public.locations SET monthly_override = NULL WHERE id = v_loc;
    UPDATE public.locations SET assigned_agent_id = v_agent_a WHERE id = v_loc;
    SELECT monthly_service_client INTO v_monthly FROM public.locations WHERE id = v_loc;
    IF v_monthly IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'auto rules did not resume after clearing the override';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 8. Changing tech/day moves the stop without destroying rows.
    v_step := 'tech/day change moves stop without deleting rows';
    SELECT count(*) INTO v_cnt FROM public.route_assignments WHERE location_id = v_loc;
    UPDATE public.locations SET assigned_agent_id = v_agent_b, day_of_week = 4 WHERE id = v_loc;
    IF (SELECT count(*) FROM public.route_assignments WHERE location_id = v_loc) < v_cnt THEN
      RAISE EXCEPTION 'DESTRUCTIVE DELETE: stop rows disappeared on tech change';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.route_assignments
       WHERE location_id = v_loc AND COALESCE(active, true) = true
         AND agent_id = v_agent_b AND day_of_week = 4
    ) THEN
      RAISE EXCEPTION 'active stop was not moved to the new tech/day';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 9. Closing a stop unlinks the tech but keeps history.
    v_step := 'closing a stop keeps history and unlinks the tech';
    UPDATE public.route_assignments SET active = false
     WHERE location_id = v_loc AND COALESCE(active, true) = true;
    IF (SELECT assigned_agent_id FROM public.locations WHERE id = v_loc) IS NOT NULL THEN
      RAISE EXCEPTION 'pool still references a tech after its stop was closed';
    END IF;
    IF (SELECT count(*) FROM public.route_assignments WHERE location_id = v_loc) = 0 THEN
      RAISE EXCEPTION 'DESTRUCTIVE DELETE: route history was wiped';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass');

    -- 10. Route changes are audited.
    v_step := 'route changes are written to the audit log';
    SELECT count(*) INTO v_cnt FROM public.route_change_log WHERE location_id = v_loc;
    IF v_cnt = 0 THEN
      RAISE EXCEPTION 'no route_change_log entries were written';
    END IF;
    results := results || jsonb_build_object('test', v_step, 'status', 'pass', 'audit_entries', v_cnt);

    -- Always undo every change made by the suite.
    RAISE EXCEPTION 'ZZ_ROLLBACK_REGRESSION_TESTS';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'ZZ_ROLLBACK_REGRESSION_TESTS' THEN
      v_failed := 1;
      results := results || jsonb_build_object('test', v_step, 'status', 'fail', 'error', SQLERRM);
    END IF;
  END;

  RETURN jsonb_build_object(
    'ran_at', now(),
    'passed', (SELECT count(*) FROM jsonb_array_elements(results) r WHERE r->>'status' = 'pass'),
    'failed', v_failed,
    'ok', v_failed = 0,
    'results', results
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.run_route_trigger_regression_tests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.run_route_trigger_regression_tests() TO authenticated;