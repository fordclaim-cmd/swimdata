CREATE OR REPLACE FUNCTION public.link_comm_to_customer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_phone text;
  v_cust uuid;
  v_p text;
BEGIN
  IF TG_TABLE_NAME = 'comm_calls' THEN
    -- Prefer explicit from/to numbers (participants is often empty from the provider)
    IF NEW.direction = 'incoming' THEN
      v_phone := public.norm_phone(NEW.from_number);
    ELSE
      v_phone := public.norm_phone(COALESCE(NEW.to_numbers[1], NEW.from_number));
    END IF;

    IF v_phone IS NULL OR length(v_phone) <> 10 THEN
      FOREACH v_p IN ARRAY COALESCE(NEW.participants, ARRAY[]::text[]) LOOP
        v_phone := public.norm_phone(v_p);
        IF v_phone IS NOT NULL AND length(v_phone) = 10 THEN EXIT; END IF;
      END LOOP;
    END IF;
  ELSE
    IF NEW.direction = 'incoming' THEN
      v_phone := public.norm_phone(NEW.from_number);
    ELSE
      v_phone := public.norm_phone(COALESCE(NEW.to_numbers[1], NEW.from_number));
    END IF;
  END IF;

  NEW.customer_phone_normalized := v_phone;

  IF v_phone IS NOT NULL AND length(v_phone) = 10 THEN
    SELECT id INTO v_cust FROM public.customers
      WHERE public.norm_phone(phone) = v_phone
      LIMIT 1;

    IF v_cust IS NULL THEN
      SELECT customer_id INTO v_cust FROM public.customer_contacts
        WHERE public.norm_phone(phone) = v_phone
        LIMIT 1;
    END IF;

    NEW.customer_id := v_cust;
  END IF;

  RETURN NEW;
END;
$function$;