
CREATE TYPE public.request_status AS ENUM ('new', 'assessment_complete', 'overdue', 'unscheduled', 'converted', 'archived');

CREATE TABLE public.requests (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  customer_id UUID REFERENCES public.customers(id) ON DELETE CASCADE NOT NULL,
  location_id UUID REFERENCES public.locations(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT,
  status public.request_status NOT NULL DEFAULT 'new',
  requested_date DATE NOT NULL DEFAULT CURRENT_DATE,
  scheduled_date DATE,
  assigned_to UUID,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can view requests"
  ON public.requests FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "Authenticated users can insert requests"
  ON public.requests FOR INSERT TO authenticated
  WITH CHECK (true);

CREATE POLICY "Authenticated users can update requests"
  ON public.requests FOR UPDATE TO authenticated
  USING (true) WITH CHECK (true);

CREATE POLICY "Admins can delete requests"
  ON public.requests FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
