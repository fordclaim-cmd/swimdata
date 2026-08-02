
CREATE TABLE public.products_services (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  type TEXT NOT NULL DEFAULT 'service' CHECK (type IN ('service', 'product')),
  unit_cost NUMERIC DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can view products_services"
  ON public.products_services FOR SELECT TO authenticated USING (true);

CREATE POLICY "Admins can manage products_services"
  ON public.products_services FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
