CREATE OR REPLACE FUNCTION public.tg_lock_service_cost()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Backend/service-role writes (no auth context) are allowed.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF COALESCE(OLD.service_cost, 0) > 0
     AND NEW.service_cost IS DISTINCT FROM OLD.service_cost
     AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Service cost is locked. Only an admin can change it once it is set.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_service_cost ON public.locations;
CREATE TRIGGER trg_lock_service_cost
BEFORE UPDATE OF service_cost ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.tg_lock_service_cost();