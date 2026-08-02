-- Track C — booking → GA4 conversion loop.
-- When a customer's invoice first becomes billable (status sent/paid/active),
-- fire a one-time GA4 book_appointment conversion via the ga-book-appointment
-- edge function. Idempotency via customers.book_reported_at.
--
-- APPLY IN LOVABLE: Cloud → Database → SQL editor. Apply AFTER the
-- ga-book-appointment edge function is deployed (the trigger calls its URL),
-- and AFTER customers.ga_client_id exists (consent/audit migration).

-- pg_net: outbound HTTP from Postgres triggers (Supabase ships it under schema extensions).
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- One-time-report guard.
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS book_reported_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.fire_book_appointment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_ga_client_id text;
  v_reported     timestamptz;
  v_secret       text;
  -- Base URL must come from configuration, never a hardcoded project ref, or the
  -- trigger will POST this project's invoice data to whatever project the literal
  -- belonged to. Set with:
  --   ALTER DATABASE postgres SET app.settings.functions_url =
  --     'https://<project-ref>.supabase.co/functions/v1';
  v_functions_url text := current_setting('app.settings.functions_url', true);
  v_url          text;
BEGIN
  -- Only billable states count as "booked".
  IF NEW.status NOT IN ('sent','paid','active') THEN
    RETURN NEW;
  END IF;
  -- On UPDATE, only when status actually transitioned into a billable state.
  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  SELECT ga_client_id, book_reported_at
    INTO v_ga_client_id, v_reported
    FROM public.customers
   WHERE id = NEW.customer_id;

  IF v_reported IS NOT NULL THEN RETURN NEW; END IF;                        -- already reported
  IF v_ga_client_id IS NULL OR v_ga_client_id = '' THEN RETURN NEW; END IF; -- no GA id to attribute

  -- Unconfigured => do nothing, rather than posting to a stale/foreign endpoint.
  IF v_functions_url IS NULL OR v_functions_url = '' THEN RETURN NEW; END IF;
  v_url := v_functions_url || '/ga-book-appointment';

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'GA_BOOK_TRIGGER_SECRET';

  PERFORM net.http_post(
    url     := v_url,
    headers := jsonb_build_object(
                 'Content-Type',     'application/json',
                 'x-trigger-secret', coalesce(v_secret, '')
               ),
    body    := jsonb_build_object(
                 'customer_id', NEW.customer_id,
                 'invoice_id',  NEW.id,
                 'amount_due',  NEW.amount_due,
                 'currency',    NEW.currency
               )
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoices_book_appointment ON public.invoices;
CREATE TRIGGER invoices_book_appointment
AFTER INSERT OR UPDATE OF status ON public.invoices
FOR EACH ROW EXECUTE FUNCTION public.fire_book_appointment();
