ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS name_source text NOT NULL DEFAULT 'contact';

UPDATE public.customers SET name_source = 'company' WHERE COALESCE(customer_type,'residential') = 'commercial' AND NULLIF(trim(COALESCE(business_name,'')),'') IS NOT NULL;

CREATE OR REPLACE FUNCTION public.sync_customer_display_name()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_company text;
  v_contact text;
  v_derived text;
BEGIN
  v_company := NULLIF(trim(COALESCE(NEW.business_name, '')), '');
  v_contact := NULLIF(trim(regexp_replace(
    COALESCE(NEW.first_name, '') || ' ' || COALESCE(NEW.last_name, ''),
    '\s+', ' ', 'g'
  )), '');

  IF COALESCE(NEW.name_source, 'contact') = 'company' THEN
    v_derived := COALESCE(v_company, v_contact);
  ELSE
    v_derived := COALESCE(v_contact, v_company);
  END IF;

  IF v_derived IS NOT NULL THEN
    NEW.name := v_derived;
  END IF;

  RETURN NEW;
END;
$$;