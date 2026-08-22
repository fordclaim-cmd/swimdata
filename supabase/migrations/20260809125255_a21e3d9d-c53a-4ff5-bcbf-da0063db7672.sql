-- 1. Atomic reorder: one statement, one transaction, advisory-locked per tech/day.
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

GRANT EXECUTE ON FUNCTION public.reorder_route_stops(uuid, integer, uuid[], date) TO authenticated;

-- 2. Cross-request edit lock so two managers can't apply route changes to the
-- same tech/day at once (advisory locks can't span separate HTTP calls).
CREATE TABLE IF NOT EXISTS public.route_edit_locks (
  agent_id uuid NOT NULL,
  day_of_week integer NOT NULL,
  locked_by uuid,
  locked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, day_of_week)
);

GRANT SELECT ON public.route_edit_locks TO authenticated;
GRANT ALL ON public.route_edit_locks TO service_role;
ALTER TABLE public.route_edit_locks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff can view route edit locks"
  ON public.route_edit_locks FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'manager'::app_role));

CREATE OR REPLACE FUNCTION public.acquire_route_edit_lock(_agent uuid, _day integer, _user uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_ok boolean := false;
BEGIN
  DELETE FROM public.route_edit_locks
   WHERE agent_id = _agent AND day_of_week = _day
     AND locked_at < now() - interval '30 seconds';

  INSERT INTO public.route_edit_locks (agent_id, day_of_week, locked_by)
  VALUES (_agent, _day, _user)
  ON CONFLICT (agent_id, day_of_week) DO NOTHING;

  GET DIAGNOSTICS v_ok = ROW_COUNT;
  RETURN v_ok;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_route_edit_lock(_agent uuid, _day integer)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  DELETE FROM public.route_edit_locks WHERE agent_id = _agent AND day_of_week = _day;
$$;

REVOKE ALL ON FUNCTION public.acquire_route_edit_lock(uuid, integer, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_route_edit_lock(uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_route_edit_lock(uuid, integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_route_edit_lock(uuid, integer) TO service_role;

-- 3. Backfill missing anchor dates so materialize_route_visits stops guessing.
UPDATE public.route_assignments
   SET anchor_date = created_at::date
 WHERE COALESCE(active, true) = true AND anchor_date IS NULL;

-- 4. Collapse duplicate route_order values per tech/day into a clean sequence.
WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY agent_id, day_of_week
                            ORDER BY route_order NULLS LAST, created_at, id)::int AS new_order
    FROM public.route_assignments
   WHERE COALESCE(active, true) = true AND agent_id IS NOT NULL AND day_of_week IS NOT NULL
)
UPDATE public.route_assignments a
   SET route_order = r.new_order
  FROM ranked r
 WHERE a.id = r.id AND a.route_order IS DISTINCT FROM r.new_order;