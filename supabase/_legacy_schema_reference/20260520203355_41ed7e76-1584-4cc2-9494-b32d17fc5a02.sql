CREATE OR REPLACE FUNCTION public.link_comm_to_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_phone text;
  v_cust uuid;
  v_p text;
BEGIN
  IF TG_TABLE_NAME = 'comm_calls' THEN
    FOREACH v_p IN ARRAY COALESCE(NEW.participants, ARRAY[]::text[]) LOOP
      v_phone := public.norm_phone(v_p);
      IF v_phone IS NOT NULL AND length(v_phone) = 10 THEN EXIT; END IF;
    END LOOP;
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

UPDATE public.comm_messages m
SET customer_id = sub.cid
FROM (
  SELECT m2.id AS mid,
         COALESCE(
           (SELECT c.id FROM public.customers c
              WHERE public.norm_phone(c.phone) = m2.customer_phone_normalized LIMIT 1),
           (SELECT cc.customer_id FROM public.customer_contacts cc
              WHERE public.norm_phone(cc.phone) = m2.customer_phone_normalized LIMIT 1)
         ) AS cid
  FROM public.comm_messages m2
  WHERE m2.customer_id IS NULL
    AND m2.customer_phone_normalized IS NOT NULL
    AND length(m2.customer_phone_normalized) = 10
) sub
WHERE m.id = sub.mid AND sub.cid IS NOT NULL;

UPDATE public.comm_calls c
SET customer_id = sub.cid
FROM (
  SELECT c2.id AS cid_row,
         COALESCE(
           (SELECT cu.id FROM public.customers cu
              WHERE public.norm_phone(cu.phone) = c2.customer_phone_normalized LIMIT 1),
           (SELECT cc.customer_id FROM public.customer_contacts cc
              WHERE public.norm_phone(cc.phone) = c2.customer_phone_normalized LIMIT 1)
         ) AS cid
  FROM public.comm_calls c2
  WHERE c2.customer_id IS NULL
    AND c2.customer_phone_normalized IS NOT NULL
    AND length(c2.customer_phone_normalized) = 10
) sub
WHERE c.id = sub.cid_row AND sub.cid IS NOT NULL;