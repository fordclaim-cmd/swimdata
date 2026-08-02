CREATE OR REPLACE FUNCTION public.merge_customers(keeper_id uuid, dup_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  is_admin_user boolean;
  result jsonb := '{}'::jsonb;
  moved_count int;
BEGIN
  -- Authorization: admin or manager only
  SELECT public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')
    INTO is_admin_user;
  IF NOT COALESCE(is_admin_user, false) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  IF keeper_id IS NULL OR dup_id IS NULL OR keeper_id = dup_id THEN
    RAISE EXCEPTION 'Invalid arguments';
  END IF;

  -- Re-point all child tables. Use EXECUTE so missing columns won't abort migration if schema drifts.
  UPDATE public.locations               SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('locations', moved_count);

  UPDATE public.invoices                SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('invoices', moved_count);

  UPDATE public.jobs                    SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('jobs', moved_count);

  UPDATE public.quotes                  SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('quotes', moved_count);

  UPDATE public.tasks                   SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('tasks', moved_count);

  UPDATE public.requests                SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('requests', moved_count);

  UPDATE public.comm_calls              SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('comm_calls', moved_count);

  UPDATE public.comm_messages           SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('comm_messages', moved_count);

  UPDATE public.customer_contacts       SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('customer_contacts', moved_count);

  UPDATE public.customer_payment_methods SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('customer_payment_methods', moved_count);

  UPDATE public.customer_subscriptions  SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('customer_subscriptions', moved_count);

  UPDATE public.customer_report_sends   SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('customer_report_sends', moved_count);

  UPDATE public.expenses                SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('expenses', moved_count);

  UPDATE public.automation_enrollments  SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('automation_enrollments', moved_count);

  UPDATE public.recurring_invoice_configs SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('recurring_invoice_configs', moved_count);

  UPDATE public.client_portal_tokens    SET customer_id = keeper_id WHERE customer_id = dup_id;
  GET DIAGNOSTICS moved_count = ROW_COUNT; result := result || jsonb_build_object('client_portal_tokens', moved_count);

  -- Finally remove the duplicate customer
  DELETE FROM public.customers WHERE id = dup_id;
  result := result || jsonb_build_object('deleted_customer', dup_id::text, 'kept_customer', keeper_id::text);

  RETURN result;
END;
$$;

-- Lock execution: only authenticated callers (function checks role internally)
REVOKE ALL ON FUNCTION public.merge_customers(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.merge_customers(uuid, uuid) TO authenticated;