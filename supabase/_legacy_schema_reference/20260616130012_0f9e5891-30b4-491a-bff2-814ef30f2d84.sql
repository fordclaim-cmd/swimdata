
-- Auto-clear monthly flag when archiving, and block setting monthly on archived
CREATE OR REPLACE FUNCTION public.enforce_monthly_requires_active()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- If location is inactive, force monthly off
  IF COALESCE(NEW.active, true) = false AND COALESCE(NEW.monthly_service_client, false) = true THEN
    -- Allow archive operations to auto-disable monthly silently
    IF TG_OP = 'UPDATE' AND OLD.active = true AND NEW.active = false THEN
      NEW.monthly_service_client := false;
    ELSE
      RAISE EXCEPTION 'Archived pools cannot be set as Monthly Service Clients. Reactivate the pool first.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_monthly_requires_active ON public.locations;
CREATE TRIGGER trg_enforce_monthly_requires_active
BEFORE INSERT OR UPDATE ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.enforce_monthly_requires_active();

-- Fix existing data
UPDATE public.locations
   SET monthly_service_client = false
 WHERE active = false AND monthly_service_client = true;
