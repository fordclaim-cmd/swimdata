CREATE OR REPLACE FUNCTION public.reorder_route_stops(
  _agent uuid,
  _day integer,
  _ids uuid[],
  _boundary date DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_from date := COALESCE(_boundary, CURRENT_DATE - 1);
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin'::app_role)
          OR public.has_role(auth.uid(), 'manager'::app_role)) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF _agent IS NULL OR _day IS NULL OR _ids IS NULL THEN RETURN; END IF;

  -- Serialize concurrent drags on the same tech/day. Released at commit.
  PERFORM pg_advisory_xact_lock(hashtextextended(_agent::text || ':' || _day::text, 42));

  WITH ranked AS (
    SELECT id, ord::int AS new_order
    FROM unnest(_ids) WITH ORDINALITY AS t(id, ord)
  ), ra AS (
    UPDATE public.route_assignments a
       SET route_order = r.new_order,
           updated_at = now(),
           updated_by = COALESCE(auth.uid(), a.updated_by)
      FROM ranked r
     WHERE a.id = r.id
       AND a.agent_id = _agent
       AND a.day_of_week = _day
       AND COALESCE(a.active, true) = true
       AND a.route_order IS DISTINCT FROM r.new_order
    RETURNING a.id
  )
  UPDATE public.visits v
     SET route_order = r.new_order,
         updated_by = COALESCE(auth.uid(), v.updated_by)
    FROM ranked r
   WHERE v.route_assignment_id = r.id
     AND v.status = 'scheduled'::visit_status
     AND v.scheduled_date > v_from
     AND v.route_order IS DISTINCT FROM r.new_order;
END;
$$;