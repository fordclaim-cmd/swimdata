CREATE OR REPLACE FUNCTION public.sync_monthly_with_agent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  was boolean := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.monthly_service_client, false) ELSE false END;
  old_agent uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD.assigned_agent_id ELSE NULL END;
BEGIN
  -- Monthly is a billing status. It is set explicitly, with two automatic rules:
  --  1) An inactive (archived) property can never be Monthly.
  --  2) Newly assigning a technician promotes the pool to Monthly.
  IF COALESCE(NEW.active, true) = false THEN
    NEW.monthly_service_client := false;
  ELSIF NEW.assigned_agent_id IS NOT NULL AND old_agent IS DISTINCT FROM NEW.assigned_agent_id THEN
    NEW.monthly_service_client := true;
  ELSE
    NEW.monthly_service_client := COALESCE(NEW.monthly_service_client, was);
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

-- Restore pools incorrectly demoted by the old derived logic (today's route cleanup batch)
UPDATE public.locations
SET monthly_service_client = true,
    monthly_deactivated_at = NULL,
    monthly_activated_at = COALESCE(monthly_activated_at, now())
WHERE COALESCE(active, true) = true
  AND COALESCE(monthly_service_client, false) = false
  AND monthly_deactivated_at IS NOT NULL
  AND monthly_deactivated_at >= now() - interval '12 hours';