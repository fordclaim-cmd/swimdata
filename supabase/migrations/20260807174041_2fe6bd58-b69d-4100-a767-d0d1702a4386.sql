CREATE OR REPLACE FUNCTION public.promote_lead_on_tech_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_location_id uuid;
  v_agent_id uuid;
  v_customer_id uuid;
  v_name text;
BEGIN
  IF TG_TABLE_NAME = 'route_assignments' THEN
    IF COALESCE(NEW.active, true) = false THEN RETURN NEW; END IF;
    v_location_id := NEW.location_id;
    v_agent_id := NEW.agent_id;
  ELSIF TG_TABLE_NAME = 'visits' THEN
    v_location_id := NEW.location_id;
    v_agent_id := NEW.agent_id;
  ELSE
    v_location_id := NEW.id;
    v_agent_id := NEW.assigned_agent_id;
  END IF;

  IF v_agent_id IS NULL OR v_location_id IS NULL THEN RETURN NEW; END IF;

  SELECT l.customer_id INTO v_customer_id
  FROM public.locations l WHERE l.id = v_location_id;
  IF v_customer_id IS NULL THEN RETURN NEW; END IF;

  SELECT COALESCE(NULLIF(c.business_name,''), c.name) INTO v_name
  FROM public.customers c
  WHERE c.id = v_customer_id AND c.status = 'lead'::customer_status;
  IF NOT FOUND THEN RETURN NEW; END IF;

  UPDATE public.customers
     SET status = 'active'::customer_status,
         lead_pipeline_status = 'customer',
         updated_at = now()
   WHERE id = v_customer_id;

  UPDATE public.locations
     SET monthly_service_client = true,
         updated_at = now()
   WHERE id = v_location_id
     AND COALESCE(active, true) = true
     AND COALESCE(monthly_service_client, false) = false;

  INSERT INTO public.activity_log (entity_type, entity_id, action, entity_label, metadata, user_id)
  VALUES ('customer', v_customer_id, 'lead_converted',
          COALESCE(v_name, 'Lead'),
          jsonb_build_object('reason', 'technician assigned'),
          auth.uid());

  RETURN NEW;
END;
$$;