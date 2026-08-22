CREATE OR REPLACE FUNCTION public.tg_normalize_route_anchor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  shift int;
BEGIN
  IF NEW.anchor_date IS NOT NULL AND NEW.day_of_week IS NOT NULL THEN
    shift := (NEW.day_of_week - EXTRACT(DOW FROM NEW.anchor_date)::int + 7) % 7;
    IF shift > 0 THEN
      NEW.anchor_date := NEW.anchor_date - (7 - shift);
      IF NEW.start_date IS NOT NULL AND NEW.anchor_date < NEW.start_date THEN
        NEW.anchor_date := NEW.anchor_date + 7;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_normalize_route_anchor ON public.route_assignments;
CREATE TRIGGER trg_normalize_route_anchor
BEFORE INSERT OR UPDATE OF anchor_date, day_of_week ON public.route_assignments
FOR EACH ROW EXECUTE FUNCTION public.tg_normalize_route_anchor();