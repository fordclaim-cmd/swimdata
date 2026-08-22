CREATE OR REPLACE FUNCTION public.sync_monthly_with_agent()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  was boolean := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.monthly_service_client, false) ELSE false END;
BEGIN
  -- Admin override always wins.
  IF NEW.monthly_override IS NOT NULL THEN
    NEW.monthly_service_client := NEW.monthly_override;
  -- Archived/inactive pools can never be Monthly.
  ELSIF COALESCE(NEW.active, true) = false THEN
    NEW.monthly_service_client := false;
  -- HARD RULE: an assigned technician always means Active Monthly.
  ELSIF NEW.assigned_agent_id IS NOT NULL THEN
    NEW.monthly_service_client := true;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.monthly_service_client := false;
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
$function$;