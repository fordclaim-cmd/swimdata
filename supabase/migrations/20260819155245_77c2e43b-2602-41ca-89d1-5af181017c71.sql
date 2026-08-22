CREATE OR REPLACE FUNCTION public.tg_normalize_route_anchor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  shift int;
BEGIN
  IF NEW.anchor_date IS NOT NULL AND NEW.day_of_week IS NOT NULL THEN
    shift := (NEW.day_of_week - EXTRACT(DOW FROM NEW.anchor_date)::int + 7) % 7;
    IF shift > 0 THEN
      -- Snap the anchor back to the most recent matching weekday.
      NEW.anchor_date := NEW.anchor_date - (7 - shift);
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;