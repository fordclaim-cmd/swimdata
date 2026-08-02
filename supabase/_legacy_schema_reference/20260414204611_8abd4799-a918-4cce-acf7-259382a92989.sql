
-- Add customer_type and business_name to customers
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS customer_type text NOT NULL DEFAULT 'residential',
  ADD COLUMN IF NOT EXISTS business_name text;

-- Create customer_contacts table
CREATE TABLE public.customer_contacts (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text,
  email text,
  role text DEFAULT 'Contact',
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.customer_contacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can manage contacts"
  ON public.customer_contacts FOR ALL
  TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Managers can view contacts"
  ON public.customer_contacts FOR SELECT
  TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Managers can insert contacts"
  ON public.customer_contacts FOR INSERT
  TO authenticated
  WITH CHECK (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Managers can update contacts"
  ON public.customer_contacts FOR UPDATE
  TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Agents can view assigned contacts"
  ON public.customer_contacts FOR SELECT
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM locations l
    WHERE l.customer_id = customer_contacts.customer_id
      AND l.assigned_agent_id = auth.uid()
  ));

CREATE INDEX idx_customer_contacts_customer_id ON public.customer_contacts(customer_id);
