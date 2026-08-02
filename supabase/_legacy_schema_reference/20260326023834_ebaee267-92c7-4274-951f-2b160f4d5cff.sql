
-- Quotes table
CREATE TABLE public.quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft',
  subject text,
  notes text,
  internal_notes text,
  amount_total integer NOT NULL DEFAULT 0,
  discount_amount integer NOT NULL DEFAULT 0,
  tax_rate numeric NOT NULL DEFAULT 0,
  valid_until date,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  approved_at timestamptz,
  converted_at timestamptz,
  rejected_at timestamptz
);

-- Quote line items
CREATE TABLE public.quote_line_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  description text NOT NULL,
  quantity integer NOT NULL DEFAULT 1,
  unit_amount integer NOT NULL DEFAULT 0,
  amount integer NOT NULL DEFAULT 0,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Add quote_id to jobs
ALTER TABLE public.jobs ADD COLUMN quote_id uuid REFERENCES public.quotes(id) ON DELETE SET NULL;

-- Add job_id to invoices
ALTER TABLE public.invoices ADD COLUMN job_id uuid REFERENCES public.jobs(id) ON DELETE SET NULL;

-- Enable RLS
ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_line_items ENABLE ROW LEVEL SECURITY;

-- RLS for quotes (admin + manager only)
CREATE POLICY "Admins can manage quotes" ON public.quotes
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'))
  WITH CHECK (has_role(auth.uid(), 'admin'));

CREATE POLICY "Managers can view quotes" ON public.quotes
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager'));

CREATE POLICY "Managers can insert quotes" ON public.quotes
  FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(), 'manager'));

CREATE POLICY "Managers can update quotes" ON public.quotes
  FOR UPDATE TO authenticated
  USING (has_role(auth.uid(), 'manager'))
  WITH CHECK (has_role(auth.uid(), 'manager'));

-- RLS for quote line items
CREATE POLICY "Admins can manage quote line items" ON public.quote_line_items
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.quotes q WHERE q.id = quote_line_items.quote_id AND has_role(auth.uid(), 'admin')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.quotes q WHERE q.id = quote_line_items.quote_id AND has_role(auth.uid(), 'admin')));

CREATE POLICY "Managers can view quote line items" ON public.quote_line_items
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.quotes q WHERE q.id = quote_line_items.quote_id AND has_role(auth.uid(), 'manager')));

CREATE POLICY "Managers can insert quote line items" ON public.quote_line_items
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.quotes q WHERE q.id = quote_line_items.quote_id AND has_role(auth.uid(), 'manager')));

-- Updated_at trigger for quotes
CREATE TRIGGER update_quotes_updated_at BEFORE UPDATE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
