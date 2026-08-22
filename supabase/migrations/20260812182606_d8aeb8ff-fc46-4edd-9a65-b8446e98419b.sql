CREATE OR REPLACE FUNCTION public.sync_monthly_with_agent()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  was boolean := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.monthly_service_client, false) ELSE false END;
  old_agent uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD.assigned_agent_id ELSE NULL END;
BEGIN
  -- Admin override always wins, even for archived pools or tech changes.
  IF NEW.monthly_override IS NOT NULL THEN
    NEW.monthly_service_client := NEW.monthly_override;
  -- Monthly is a billing status with automatic rules:
  --  1) An inactive (archived) property can never be Monthly.
  --  2) Assigning a technician promotes the pool to Monthly.
  --  3) A brand new property without a technician is never Monthly.
  ELSIF COALESCE(NEW.active, true) = false THEN
    NEW.monthly_service_client := false;
  ELSIF NEW.assigned_agent_id IS NOT NULL AND old_agent IS DISTINCT FROM NEW.assigned_agent_id THEN
    NEW.monthly_service_client := true;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.monthly_service_client := (NEW.assigned_agent_id IS NOT NULL);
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