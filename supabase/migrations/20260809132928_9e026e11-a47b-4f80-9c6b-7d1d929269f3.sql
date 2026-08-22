CREATE TABLE public.route_change_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid,
  location_id uuid,
  location_label text,
  action text NOT NULL,
  source text NOT NULL DEFAULT 'direct',
  agent_id uuid,
  previous_agent_id uuid,
  day_of_week integer,
  previous_day_of_week integer,
  route_order integer,
  previous_route_order integer,
  actor_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_route_change_log_changed_at ON public.route_change_log (changed_at DESC);
CREATE INDEX idx_route_change_log_agent ON public.route_change_log (agent_id, day_of_week, changed_at DESC);
CREATE INDEX idx_route_change_log_location ON public.route_change_log (location_id, changed_at DESC);

GRANT SELECT ON public.route_change_log TO authenticated;
GRANT ALL ON public.route_change_log TO service_role;
ALTER TABLE public.route_change_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view route change log"
ON public.route_change_log FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE OR REPLACE FUNCTION public.tg_log_route_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_action text;
  v_label text;
  v_actor uuid;
  v_source text;
  v_loc uuid;
  v_details jsonb := '{}'::jsonb;
  v_was_open boolean;
  v_is_open boolean;
BEGIN
  v_source := CASE WHEN pg_trigger_depth() > 1 THEN 'cascade' ELSE 'direct' END;
  v_loc := COALESCE(NEW.location_id, OLD.location_id);

  SELECT COALESCE(NULLIF(l.name, ''), l.address) INTO v_label
  FROM public.locations l WHERE l.id = v_loc;

  IF TG_OP = 'INSERT' THEN
    v_action := 'added';
    v_actor := COALESCE(auth.uid(), NEW.created_by, NEW.updated_by);
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'deleted';
    v_actor := auth.uid();
  ELSE
    v_actor := COALESCE(auth.uid(), NEW.updated_by);
    v_was_open := COALESCE(OLD.active, true) AND (OLD.end_date IS NULL OR OLD.end_date >= CURRENT_DATE);
    v_is_open  := COALESCE(NEW.active, true) AND (NEW.end_date IS NULL OR NEW.end_date >= CURRENT_DATE);

    IF v_was_open AND NOT v_is_open THEN
      v_action := 'unassigned';
    ELSIF NOT v_was_open AND v_is_open THEN
      v_action := 'restored';
    ELSIF NEW.agent_id IS DISTINCT FROM OLD.agent_id THEN
      v_action := 'reassigned';
    ELSIF NEW.day_of_week IS DISTINCT FROM OLD.day_of_week THEN
      v_action := 'moved_day';
    ELSIF NEW.route_order IS DISTINCT FROM OLD.route_order THEN
      v_action := 'reordered';
    ELSIF NEW.visit_frequency IS DISTINCT FROM OLD.visit_frequency THEN
      v_action := 'frequency_changed';
      v_details := jsonb_build_object('from', OLD.visit_frequency, 'to', NEW.visit_frequency);
    ELSE
      RETURN NULL;
    END IF;
  END IF;

  INSERT INTO public.route_change_log (
    assignment_id, location_id, location_label, action, source,
    agent_id, previous_agent_id, day_of_week, previous_day_of_week,
    route_order, previous_route_order, actor_id, details
  ) VALUES (
    COALESCE(NEW.id, OLD.id),
    v_loc,
    v_label,
    v_action,
    v_source,
    NEW.agent_id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.agent_id WHEN TG_OP = 'DELETE' THEN OLD.agent_id ELSE NULL END,
    COALESCE(NEW.day_of_week, OLD.day_of_week),
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.day_of_week ELSE NULL END,
    NEW.route_order,
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.route_order ELSE NULL END,
    v_actor,
    v_details
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_log_route_change
AFTER INSERT OR UPDATE OR DELETE ON public.route_assignments
FOR EACH ROW EXECUTE FUNCTION public.tg_log_route_change();