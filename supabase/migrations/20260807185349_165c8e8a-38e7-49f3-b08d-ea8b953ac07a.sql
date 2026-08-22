-- 1. Auto-generated stops inherit the route assignment's creator
CREATE OR REPLACE FUNCTION public.materialize_route_visits(days_ahead integer DEFAULT 14)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  inserted_count int := 0;
BEGIN
  WITH cadence AS (
    SELECT ra.id, ra.location_id, ra.agent_id, ra.day_of_week,
           ra.visit_frequency, ra.route_order, ra.end_date,
           ra.created_by AS ra_created_by,
           (COALESCE(ra.anchor_date, ra.created_at::date)
             + ((ra.day_of_week - EXTRACT(DOW FROM COALESCE(ra.anchor_date, ra.created_at::date))::int + 7) % 7)
           ) AS anchor,
           CASE ra.visit_frequency::text
             WHEN 'biweekly_maintenance'  THEN 14
             WHEN 'triweekly_maintenance' THEN 21
             ELSE 7
           END AS iv
      FROM public.route_assignments ra
     WHERE COALESCE(ra.active, true) = true
       AND ra.agent_id IS NOT NULL
       AND ra.day_of_week IS NOT NULL
  ),
  dates AS (
    SELECT c.*, d::date AS sched
      FROM cadence c,
           generate_series(CURRENT_DATE, CURRENT_DATE + days_ahead, interval '1 day') AS d
     WHERE EXTRACT(DOW FROM d)::int = c.day_of_week
       AND (d::date - c.anchor) >= 0
       AND ((d::date - c.anchor) % c.iv) = 0
       AND (c.end_date IS NULL OR d::date <= c.end_date)
  ),
  ins AS (
    INSERT INTO public.visits
      (route_assignment_id, location_id, agent_id, scheduled_date,
       visit_type, route_order, status, created_by, updated_by)
    SELECT id, location_id, agent_id, sched,
           visit_frequency, route_order, 'scheduled',
           COALESCE(ra_created_by, auth.uid()), COALESCE(ra_created_by, auth.uid())
      FROM dates
    ON CONFLICT (route_assignment_id, scheduled_date) DO NOTHING
    RETURNING 1
  )
  SELECT COUNT(*) INTO inserted_count FROM ins;
  RETURN inserted_count;
END;
$function$;

-- 2. Change log falls back to the row's stamped actor when auth.uid() is absent
CREATE OR REPLACE FUNCTION public.tg_audit_row_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  k text;
  changes jsonb := '[]'::jsonb;
  v_entity text;
  v_label text;
  v_actor uuid;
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

  v_actor := COALESCE(auth.uid(), (n->>'updated_by')::uuid, (o->>'updated_by')::uuid);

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
    v_actor,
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
$function$;

-- 3. Route re-ranking after a completion is attributed to the acting technician
CREATE OR REPLACE FUNCTION public.promote_completed_stop(_agent uuid, _date date, _kind text, _id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF _agent IS NULL OR _date IS NULL THEN RETURN; END IF;

  WITH stops AS (
    SELECT v.id, 'visit'::text AS kind, COALESCE(v.route_order, 9999) AS ro,
           (v.status::text = 'completed') AS done
    FROM public.visits v
    WHERE v.agent_id = _agent AND v.scheduled_date = _date
      AND v.status <> 'cancelled'::visit_status
    UNION ALL
    SELECT j.id, 'job', COALESCE(j.route_order, 9999),
           (j.status::text = 'completed')
    FROM public.jobs j
    WHERE j.assigned_agent_id = _agent AND j.scheduled_date = _date
      AND j.status = ANY (ARRAY['pending','scheduled','in_progress','completed']::job_status[])
    UNION ALL
    SELECT r.id, 'request', COALESCE(r.route_order, 9998),
           (r.status = ANY (ARRAY['assessment_complete','converted']::request_status[]))
    FROM public.requests r
    WHERE r.assigned_to = _agent AND r.scheduled_date = _date
      AND r.status <> 'archived'::request_status
  ), ranked AS (
    SELECT id, kind,
           (row_number() OVER (
              ORDER BY CASE WHEN done THEN 0 ELSE 1 END,
                       CASE WHEN id = _id AND kind = _kind THEN 1 ELSE 0 END,
                       ro, id
            ) - 1)::int AS new_order
    FROM stops
  )
  , u1 AS (
    UPDATE public.visits v
       SET route_order = k.new_order,
           updated_by = COALESCE(v_actor, v.updated_by)
    FROM ranked k WHERE k.kind = 'visit' AND k.id = v.id
      AND v.route_order IS DISTINCT FROM k.new_order
    RETURNING 1
  )
  , u2 AS (
    UPDATE public.jobs j
       SET route_order = k.new_order,
           updated_by = COALESCE(v_actor, j.updated_by)
    FROM ranked k WHERE k.kind = 'job' AND k.id = j.id
      AND j.route_order IS DISTINCT FROM k.new_order
    RETURNING 1
  )
  UPDATE public.requests r
     SET route_order = k.new_order,
         updated_by = COALESCE(v_actor, r.updated_by)
  FROM ranked k WHERE k.kind = 'request' AND k.id = r.id
    AND r.route_order IS DISTINCT FROM k.new_order;
END;
$function$;

-- 4. Backfill creators on generated stops from their route assignment
UPDATE public.visits v
SET created_by = ra.created_by,
    updated_by = COALESCE(v.updated_by, ra.created_by)
FROM public.route_assignments ra
WHERE ra.id = v.route_assignment_id
  AND v.created_by IS NULL
  AND ra.created_by IS NOT NULL;
