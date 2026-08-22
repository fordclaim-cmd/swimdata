DELETE FROM public.visits
WHERE id IN (
  'b1a759fc-1b7a-44e6-b5dd-656abb9be382'::uuid,
  '18c89009-f1fb-42a6-adb2-584343d4bf89'::uuid
)
AND scheduled_date = DATE '2026-08-06';

CREATE OR REPLACE FUNCTION public.validate_visit_assignment_window()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  assignment_anchor date;
  assignment_end date;
BEGIN
  IF NEW.route_assignment_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT anchor_date, end_date
  INTO assignment_anchor, assignment_end
  FROM public.route_assignments
  WHERE id = NEW.route_assignment_id;

  IF assignment_anchor IS NOT NULL AND NEW.scheduled_date < assignment_anchor THEN
    RAISE EXCEPTION 'Route stop date (%) cannot be before assignment start date (%)', NEW.scheduled_date, assignment_anchor
      USING ERRCODE = '23514';
  END IF;

  IF assignment_end IS NOT NULL AND NEW.scheduled_date > assignment_end THEN
    RAISE EXCEPTION 'Route stop date (%) cannot be after assignment end date (%)', NEW.scheduled_date, assignment_end
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS visits_validate_assignment_window ON public.visits;
CREATE TRIGGER visits_validate_assignment_window
BEFORE INSERT OR UPDATE OF route_assignment_id, scheduled_date
ON public.visits
FOR EACH ROW
EXECUTE FUNCTION public.validate_visit_assignment_window();