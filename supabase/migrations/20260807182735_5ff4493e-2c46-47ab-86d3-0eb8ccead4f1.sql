CREATE OR REPLACE FUNCTION public.tg_audit_row_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  k text;
  changes jsonb := '[]'::jsonb;
  v_entity text;
  v_label text;
  skip_cols text[] := ARRAY['updated_at','updated_by','created_at','created_by'];
BEGIN
  FOR k IN SELECT jsonb_object_keys(n) LOOP
    IF k = ANY(skip_cols) THEN CONTINUE; END IF;
    IF (o->k) IS DISTINCT FROM (n->k) THEN
      changes := changes || jsonb_build_object('field', k, 'from', o->k, 'to', n->k);
    END IF;
  END LOOP;

  IF jsonb_array_length(changes) = 0 THEN
    RETURN NEW;
  END IF;

  CASE TG_TABLE_NAME
    WHEN 'visits' THEN
      v_entity := 'visit';
      v_label := coalesce(n->>'visit_type','Visit') || ' — ' || coalesce(n->>'scheduled_date','');
    ELSE
      v_entity := TG_TABLE_NAME;
      v_label := NULL;
  END CASE;

  INSERT INTO public.activity_log (user_id, action, entity_type, entity_id, entity_label, metadata)
  VALUES (
    auth.uid(),
    'update',
    v_entity,
    (n->>'id')::uuid,
    nullif(btrim(coalesce(v_label,'')), ''),
    jsonb_build_object(
      'source', CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'app' END,
      'table', TG_TABLE_NAME,
      'changes', changes
    )
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_visits_upd ON public.visits;
CREATE TRIGGER audit_visits_upd
AFTER UPDATE ON public.visits
FOR EACH ROW EXECUTE FUNCTION public.tg_audit_row_update();