CREATE OR REPLACE FUNCTION public.tg_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rec jsonb;
  v_entity text;
  v_label text;
  v_action text;
  v_id uuid;
  v_meta jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    rec := to_jsonb(OLD);
    v_action := 'delete';
  ELSE
    rec := to_jsonb(NEW);
    v_action := 'create';
  END IF;

  v_id := (rec->>'id')::uuid;

  CASE TG_TABLE_NAME
    WHEN 'requests' THEN
      v_entity := 'request';
      v_label := coalesce(rec->>'title', rec->>'request_type', 'Work order');
    WHEN 'customers' THEN
      v_entity := CASE WHEN rec->>'status' = 'lead' THEN 'lead' ELSE 'customer' END;
      v_label := coalesce(nullif(rec->>'display_name',''), nullif(rec->>'business_name',''),
                          trim(coalesce(rec->>'first_name','') || ' ' || coalesce(rec->>'last_name','')));
    WHEN 'locations' THEN
      v_entity := 'location';
      v_label := coalesce(nullif(rec->>'name',''), rec->>'address');
    WHEN 'visits' THEN
      v_entity := 'visit';
      v_label := coalesce(rec->>'visit_type','Visit') || ' — ' || coalesce(rec->>'scheduled_date','');
    WHEN 'jobs' THEN
      v_entity := 'job';
      v_label := coalesce(rec->>'title','Job');
    WHEN 'quotes' THEN
      v_entity := 'quote';
      v_label := coalesce(rec->>'quote_number', rec->>'title', 'Quote');
    WHEN 'invoices' THEN
      v_entity := 'invoice';
      v_label := coalesce(rec->>'invoice_number','Invoice');
    WHEN 'tasks' THEN
      v_entity := 'task';
      v_label := coalesce(rec->>'title','Task');
    WHEN 'expenses' THEN
      v_entity := 'expense';
      v_label := coalesce(rec->>'description','Expense');
    ELSE
      v_entity := TG_TABLE_NAME;
      v_label := NULL;
  END CASE;

  v_meta := jsonb_build_object('source', CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'app' END, 'table', TG_TABLE_NAME);

  IF TG_TABLE_NAME = 'visits' THEN
    v_meta := v_meta || jsonb_build_object(
      'agent_id', rec->>'agent_id',
      'scheduled_date', rec->>'scheduled_date',
      'status', rec->>'status'
    );
  END IF;

  INSERT INTO public.activity_log (user_id, action, entity_type, entity_id, entity_label, metadata)
  VALUES (
    auth.uid(),
    v_action,
    v_entity,
    v_id,
    nullif(btrim(coalesce(v_label,'')), ''),
    v_meta
  );

  RETURN COALESCE(NEW, OLD);
EXCEPTION WHEN OTHERS THEN
  RETURN COALESCE(NEW, OLD);
END;
$$;