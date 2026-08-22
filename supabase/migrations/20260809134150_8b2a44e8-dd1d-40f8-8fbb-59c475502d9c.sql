CREATE TABLE IF NOT EXISTS public.location_service_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  field text NOT NULL,
  previous_value text,
  new_value text,
  actor_id uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.location_service_history TO authenticated;
GRANT ALL ON public.location_service_history TO service_role;

ALTER TABLE public.location_service_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view pool service history"
ON public.location_service_history FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS idx_location_service_history_loc
  ON public.location_service_history (location_id, changed_at DESC);

CREATE OR REPLACE FUNCTION public.tg_log_location_service_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id THEN
    INSERT INTO public.location_service_history (location_id, field, previous_value, new_value, actor_id)
    VALUES (NEW.id, 'assigned_agent_id', OLD.assigned_agent_id::text, NEW.assigned_agent_id::text, v_actor);
  END IF;

  IF NEW.day_of_week IS DISTINCT FROM OLD.day_of_week THEN
    INSERT INTO public.location_service_history (location_id, field, previous_value, new_value, actor_id)
    VALUES (NEW.id, 'day_of_week', OLD.day_of_week::text, NEW.day_of_week::text, v_actor);
  END IF;

  IF NEW.visit_frequency IS DISTINCT FROM OLD.visit_frequency THEN
    INSERT INTO public.location_service_history (location_id, field, previous_value, new_value, actor_id)
    VALUES (NEW.id, 'visit_frequency', OLD.visit_frequency::text, NEW.visit_frequency::text, v_actor);
  END IF;

  IF NEW.monthly_service_client IS DISTINCT FROM OLD.monthly_service_client THEN
    INSERT INTO public.location_service_history (location_id, field, previous_value, new_value, actor_id)
    VALUES (NEW.id, 'monthly_service_client', OLD.monthly_service_client::text, NEW.monthly_service_client::text, v_actor);
  END IF;

  IF NEW.monthly_override IS DISTINCT FROM OLD.monthly_override THEN
    INSERT INTO public.location_service_history (location_id, field, previous_value, new_value, actor_id)
    VALUES (NEW.id, 'monthly_override', OLD.monthly_override::text, NEW.monthly_override::text, v_actor);
  END IF;

  IF NEW.active IS DISTINCT FROM OLD.active THEN
    INSERT INTO public.location_service_history (location_id, field, previous_value, new_value, actor_id)
    VALUES (NEW.id, 'active', OLD.active::text, NEW.active::text, v_actor);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_location_service_change ON public.locations;
CREATE TRIGGER trg_log_location_service_change
AFTER UPDATE OF assigned_agent_id, day_of_week, visit_frequency, monthly_service_client, monthly_override, active
ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.tg_log_location_service_change();