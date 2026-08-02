-- Auto-advance lead pipeline to 'contacted' when a call is logged for the customer
CREATE OR REPLACE FUNCTION public.advance_lead_pipeline_on_call()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.customer_id IS NOT NULL THEN
    UPDATE public.customers
       SET lead_pipeline_status = 'contacted'
     WHERE id = NEW.customer_id
       AND lead_pipeline_status = 'lead';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_advance_lead_on_call ON public.comm_calls;
CREATE TRIGGER trg_advance_lead_on_call
AFTER INSERT ON public.comm_calls
FOR EACH ROW
EXECUTE FUNCTION public.advance_lead_pipeline_on_call();