
CREATE TABLE public.recurring_invoice_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  description text NOT NULL DEFAULT 'Monthly Pool Service',
  amount integer NOT NULL DEFAULT 0,
  day_of_month integer NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  last_generated_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT day_of_month_range CHECK (day_of_month >= 1 AND day_of_month <= 28)
);

ALTER TABLE public.recurring_invoice_configs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can manage recurring configs"
  ON public.recurring_invoice_configs FOR ALL
  TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Managers can view recurring configs"
  ON public.recurring_invoice_configs FOR SELECT
  TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE TRIGGER update_recurring_invoice_configs_updated_at
  BEFORE UPDATE ON public.recurring_invoice_configs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
