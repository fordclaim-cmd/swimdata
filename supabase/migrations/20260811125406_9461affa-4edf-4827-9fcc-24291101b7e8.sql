CREATE OR REPLACE FUNCTION public.default_route_assignment_no_end()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- A brand new route stop must repeat forever unless an explicit FUTURE
  -- stop date is chosen. A stale/boundary end_date inherited from a prior
  -- edit would otherwise cap the route on its very first service date.
  IF NEW.end_date IS NOT NULL
     AND NEW.end_date <= GREATEST(COALESCE(NEW.anchor_date, CURRENT_DATE), CURRENT_DATE) THEN
    NEW.end_date := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_default_route_assignment_no_end ON public.route_assignments;
CREATE TRIGGER trg_default_route_assignment_no_end
BEFORE INSERT ON public.route_assignments
FOR EACH ROW EXECUTE FUNCTION public.default_route_assignment_no_end();