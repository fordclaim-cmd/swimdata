DROP INDEX IF EXISTS public.customers_email_unique_ci;
DROP INDEX IF EXISTS public.customers_phone_unique_norm;

CREATE OR REPLACE FUNCTION public.prevent_duplicate_customer_contact()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_name text;
BEGIN
  IF NEW.status = 'archived' THEN
    RETURN NEW;
  END IF;

  IF NEW.email IS NOT NULL AND btrim(NEW.email) <> '' THEN
    SELECT name INTO existing_name
    FROM public.customers
    WHERE status <> 'archived'
      AND lower(btrim(email)) = lower(btrim(NEW.email))
      AND id <> NEW.id
    LIMIT 1;
    IF existing_name IS NOT NULL THEN
      RAISE EXCEPTION 'customers_email_unique_ci: That email is already used by %', existing_name
        USING ERRCODE = '23505';
    END IF;
  END IF;

  IF NEW.phone IS NOT NULL AND public.norm_phone(NEW.phone) IS NOT NULL AND public.norm_phone(NEW.phone) <> '' THEN
    SELECT name INTO existing_name
    FROM public.customers
    WHERE status <> 'archived'
      AND public.norm_phone(phone) = public.norm_phone(NEW.phone)
      AND id <> NEW.id
    LIMIT 1;
    IF existing_name IS NOT NULL THEN
      RAISE EXCEPTION 'customers_phone_unique_norm: That phone number is already used by %', existing_name
        USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_duplicate_customer_contact ON public.customers;
CREATE TRIGGER trg_prevent_duplicate_customer_contact
BEFORE INSERT ON public.customers
FOR EACH ROW EXECUTE FUNCTION public.prevent_duplicate_customer_contact();