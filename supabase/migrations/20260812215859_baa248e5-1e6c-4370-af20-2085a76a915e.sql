CREATE OR REPLACE FUNCTION public.sync_customer_display_name()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path = public
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.can_access_customer(_customer_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT _customer_id IS NOT NULL AND (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR has_role(auth.uid(), 'office'::app_role)
    OR has_role(auth.uid(), 'hr'::app_role)
    OR EXISTS (
      SELECT 1 FROM locations l
      WHERE l.customer_id = _customer_id
        AND l.assigned_agent_id = auth.uid()
    )
  );
$$;

GRANT EXECUTE ON FUNCTION public.can_access_customer(uuid) TO authenticated;

DROP POLICY IF EXISTS "Authenticated can read customer comments" ON public.customer_comments;
CREATE POLICY "Staff can read permitted customer comments"
ON public.customer_comments FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.can_access_customer(customer_id));

DROP POLICY IF EXISTS "Staff can view customer reports" ON public.customer_reports;
CREATE POLICY "Staff can view permitted customer reports"
ON public.customer_reports FOR SELECT TO authenticated
USING (created_by = auth.uid() OR public.can_access_customer(customer_id));