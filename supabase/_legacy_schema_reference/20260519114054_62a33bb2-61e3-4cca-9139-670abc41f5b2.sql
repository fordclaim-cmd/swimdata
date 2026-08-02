CREATE TABLE public.invoice_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL,
  location_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, location_id)
);

CREATE INDEX idx_invoice_locations_invoice ON public.invoice_locations(invoice_id);
CREATE INDEX idx_invoice_locations_location ON public.invoice_locations(location_id);

ALTER TABLE public.invoice_locations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view invoice locations"
ON public.invoice_locations FOR SELECT TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Admins and managers can manage invoice locations"
ON public.invoice_locations FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
WITH CHECK (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));