-- 1. Report: visits whose tech/day disagrees with the recurring route assignment
CREATE OR REPLACE FUNCTION public.route_sync_issues()
RETURNS TABLE (
  location_id uuid,
  location_name text,
  customer_name text,
  location_active boolean,
  visit_agent_id uuid,
  visit_agent_name text,
  visit_count integer,
  visit_days integer[],
  next_visit_date date,
  assignment_id uuid,
  assignment_agent_id uuid,
  assignment_agent_name text,
  assignment_day integer,
  reason text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH w AS (
    SELECT v.*
    FROM public.visits v
    WHERE v.scheduled_date BETWEEN CURRENT_DATE - 7 AND CURRENT_DATE + 21
      AND v.status <> 'cancelled'
      AND v.agent_id IS NOT NULL
      AND v.job_id IS NULL
  ),
  bad AS (
    SELECT w.*
    FROM w
    WHERE NOT EXISTS (
      SELECT 1 FROM public.route_assignments ra
      WHERE ra.location_id = w.location_id
        AND ra.active
        AND ra.agent_id = w.agent_id
    )
  ),
  grouped AS (
    SELECT b.location_id,
           b.agent_id,
           COUNT(*)::int AS visit_count,
           ARRAY_AGG(DISTINCT EXTRACT(DOW FROM b.scheduled_date)::int ORDER BY EXTRACT(DOW FROM b.scheduled_date)::int) AS visit_days,
           MIN(b.scheduled_date) AS next_visit_date
    FROM bad b
    GROUP BY b.location_id, b.agent_id
  )
  SELECT
    g.location_id,
    l.name,
    c.name,
    COALESCE(l.active, false),
    g.agent_id,
    vp.full_name,
    g.visit_count,
    g.visit_days,
    g.next_visit_date,
    ra.id,
    ra.agent_id,
    ap.full_name,
    ra.day_of_week,
    CASE
      WHEN COALESCE(l.active, false) = false THEN 'inactive_pool'
      WHEN ra.id IS NULL THEN 'no_assignment'
      WHEN ra.agent_id IS NULL THEN 'no_tech'
      ELSE 'different_tech'
    END
  FROM grouped g
  JOIN public.locations l ON l.id = g.location_id
  LEFT JOIN public.customers c ON c.id = l.customer_id
  LEFT JOIN public.profiles vp ON vp.user_id = g.agent_id
  LEFT JOIN LATERAL (
    SELECT r.* FROM public.route_assignments r
    WHERE r.location_id = g.location_id AND r.active
    ORDER BY r.updated_at DESC, r.created_at DESC
    LIMIT 1
  ) ra ON true
  LEFT JOIN public.profiles ap ON ap.user_id = ra.agent_id
  WHERE public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')
  ORDER BY vp.full_name NULLS LAST, l.name;
$$;

REVOKE ALL ON FUNCTION public.route_sync_issues() FROM public;
GRANT EXECUTE ON FUNCTION public.route_sync_issues() TO authenticated;

-- 2. Repair: make the recurring route match what the visits actually do
CREATE OR REPLACE FUNCTION public.sync_assignment_from_visits(
  _location_id uuid,
  _agent_id uuid,
  _day integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ra_id uuid;
  v_prev_agent uuid;
  v_prev_day int;
  v_order int;
  v_label text;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Only admins and managers can repair routes';
  END IF;

  SELECT name INTO v_label FROM public.locations WHERE id = _location_id;

  SELECT id, agent_id, day_of_week
    INTO v_ra_id, v_prev_agent, v_prev_day
    FROM public.route_assignments
   WHERE location_id = _location_id AND active
   ORDER BY updated_at DESC, created_at DESC
   LIMIT 1;

  IF v_ra_id IS NULL THEN
    SELECT COALESCE(MAX(route_order), -1) + 1 INTO v_order
      FROM public.route_assignments
     WHERE agent_id IS NOT DISTINCT FROM _agent_id AND day_of_week = _day AND active;

    INSERT INTO public.route_assignments
      (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date)
    SELECT _location_id, _agent_id, _day,
           COALESCE(l.visit_frequency, 'weekly_maintenance'::visit_type),
           COALESCE(v_order, 0), true, CURRENT_DATE
      FROM public.locations l WHERE l.id = _location_id
    RETURNING id INTO v_ra_id;
  ELSE
    UPDATE public.route_assignments
       SET agent_id = _agent_id,
           day_of_week = _day,
           updated_at = now()
     WHERE id = v_ra_id;
  END IF;

  -- Point the upcoming visits at the (now correct) assignment.
  UPDATE public.visits
     SET route_assignment_id = v_ra_id
   WHERE location_id = _location_id
     AND agent_id = _agent_id
     AND scheduled_date >= CURRENT_DATE - 7
     AND status <> 'cancelled';

  INSERT INTO public.route_change_log
    (assignment_id, location_id, location_label, action, source, agent_id, previous_agent_id,
     day_of_week, previous_day_of_week, actor_id, details)
  VALUES
    (v_ra_id, _location_id, v_label, 'route_synced_from_visits', 'route_sync_repair',
     _agent_id, v_prev_agent, _day, v_prev_day, auth.uid(), '{}'::jsonb);

  RETURN v_ra_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_assignment_from_visits(uuid, uuid, integer) FROM public;
GRANT EXECUTE ON FUNCTION public.sync_assignment_from_visits(uuid, uuid, integer) TO authenticated;

-- 3. Repair: push the recurring route back onto the upcoming visits
CREATE OR REPLACE FUNCTION public.sync_visits_from_assignment(_location_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ra RECORD;
  v_updated int := 0;
  v_label text;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Only admins and managers can repair routes';
  END IF;

  SELECT name INTO v_label FROM public.locations WHERE id = _location_id;

  SELECT * INTO v_ra
    FROM public.route_assignments
   WHERE location_id = _location_id AND active
   ORDER BY updated_at DESC, created_at DESC
   LIMIT 1;

  IF v_ra.id IS NULL THEN
    RAISE EXCEPTION 'This pool has no active route assignment to sync from';
  END IF;

  UPDATE public.visits
     SET agent_id = v_ra.agent_id,
         route_assignment_id = v_ra.id
   WHERE location_id = _location_id
     AND scheduled_date >= CURRENT_DATE
     AND status = 'scheduled'
     AND (agent_id IS DISTINCT FROM v_ra.agent_id OR route_assignment_id IS DISTINCT FROM v_ra.id);
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  INSERT INTO public.route_change_log
    (assignment_id, location_id, location_label, action, source, agent_id,
     day_of_week, actor_id, details)
  VALUES
    (v_ra.id, _location_id, v_label, 'visits_synced_from_route', 'route_sync_repair',
     v_ra.agent_id, v_ra.day_of_week, auth.uid(), jsonb_build_object('visits_updated', v_updated));

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_visits_from_assignment(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.sync_visits_from_assignment(uuid) TO authenticated;

-- 4. Repair: take a pool off the route entirely (used for inactive pools)
CREATE OR REPLACE FUNCTION public.remove_location_from_route(_location_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted int := 0;
  v_label text;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager')) THEN
    RAISE EXCEPTION 'Only admins and managers can repair routes';
  END IF;

  SELECT name INTO v_label FROM public.locations WHERE id = _location_id;

  UPDATE public.route_assignments
     SET active = false,
         end_date = COALESCE(end_date, CURRENT_DATE),
         updated_at = now()
   WHERE location_id = _location_id AND active;

  DELETE FROM public.visits
   WHERE location_id = _location_id
     AND scheduled_date >= CURRENT_DATE
     AND status = 'scheduled';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO public.route_change_log
    (location_id, location_label, action, source, actor_id, details)
  VALUES
    (_location_id, v_label, 'removed_from_route', 'route_sync_repair', auth.uid(),
     jsonb_build_object('visits_deleted', v_deleted));

  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_location_from_route(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.remove_location_from_route(uuid) TO authenticated;