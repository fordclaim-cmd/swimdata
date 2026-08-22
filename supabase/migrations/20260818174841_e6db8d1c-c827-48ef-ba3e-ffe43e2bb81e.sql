CREATE OR REPLACE FUNCTION public.auto_enroll_monthly_reports()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.monthly_service_client IS TRUE
     AND (TG_OP = 'INSERT' OR COALESCE(OLD.monthly_service_client, false) IS FALSE)
  THEN
    NEW.send_visit_reports := true;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_enroll_monthly_reports ON public.locations;
CREATE TRIGGER trg_auto_enroll_monthly_reports
BEFORE INSERT OR UPDATE OF monthly_service_client ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.auto_enroll_monthly_reports();