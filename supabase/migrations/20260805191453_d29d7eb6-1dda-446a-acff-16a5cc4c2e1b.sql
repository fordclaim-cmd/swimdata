
ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS monthly_activated_at timestamptz,
  ADD COLUMN IF NOT EXISTS monthly_deactivated_at timestamptz;

CREATE OR REPLACE FUNCTION public.sync_monthly_with_agent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  was boolean := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.monthly_service_client, false) ELSE false END;
BEGIN
  -- Monthly Active is derived from having an assigned pool technician on an active property
  IF NEW.assigned_agent_id IS NOT NULL AND COALESCE(NEW.active, true) = true THEN
    NEW.monthly_service_client := true;
  ELSE
    NEW.monthly_service_client := false;
  END IF;

  IF NEW.monthly_service_client = true AND was = false THEN
    NEW.monthly_activated_at := now();
    NEW.monthly_deactivated_at := NULL;
  ELSIF NEW.monthly_service_client = false AND was = true THEN
    NEW.monthly_deactivated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_monthly_with_agent ON public.locations;
CREATE TRIGGER trg_sync_monthly_with_agent
BEFORE INSERT OR UPDATE OF assigned_agent_id, active, monthly_service_client ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.sync_monthly_with_agent();

-- Backfill existing data
UPDATE public.locations
SET monthly_activated_at = COALESCE(monthly_activated_at, updated_at, created_at)
WHERE assigned_agent_id IS NOT NULL AND COALESCE(active, true) = true;

UPDATE public.locations
SET monthly_deactivated_at = COALESCE(monthly_deactivated_at, updated_at)
WHERE COALESCE(monthly_service_client, false) = true
  AND (assigned_agent_id IS NULL OR COALESCE(active, true) = false);

UPDATE public.locations
SET monthly_service_client = (assigned_agent_id IS NOT NULL AND COALESCE(active, true) = true)
WHERE COALESCE(monthly_service_client, false) <> (assigned_agent_id IS NOT NULL AND COALESCE(active, true) = true);
