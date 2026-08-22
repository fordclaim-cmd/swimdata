CREATE TABLE public.customer_reports (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  title text not null,
  report_type text not null default 'pool_inspection',
  source text not null default 'internal',
  performed_by text,
  report_date date not null default (now() at time zone 'utc')::date,
  notes text,
  file_path text,
  file_name text,
  mime_type text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_reports TO authenticated;
GRANT ALL ON public.customer_reports TO service_role;

ALTER TABLE public.customer_reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can view customer reports" ON public.customer_reports
FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

CREATE POLICY "Staff can create customer reports" ON public.customer_reports
FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "Admins and managers can update customer reports" ON public.customer_reports
FOR UPDATE TO authenticated USING (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'manager') OR created_by = auth.uid());

CREATE POLICY "Admins and managers can delete customer reports" ON public.customer_reports
FOR DELETE TO authenticated USING (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'manager') OR created_by = auth.uid());

CREATE TRIGGER trg_customer_reports_actor
BEFORE INSERT OR UPDATE ON public.customer_reports
FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

CREATE INDEX idx_customer_reports_customer ON public.customer_reports(customer_id, report_date DESC);

CREATE POLICY "Staff can read customer report files" ON storage.objects
FOR SELECT TO authenticated USING (bucket_id = 'customer-reports');

CREATE POLICY "Staff can upload customer report files" ON storage.objects
FOR INSERT TO authenticated WITH CHECK (bucket_id = 'customer-reports');

CREATE POLICY "Staff can update customer report files" ON storage.objects
FOR UPDATE TO authenticated USING (bucket_id = 'customer-reports');

CREATE POLICY "Admins can delete customer report files" ON storage.objects
FOR DELETE TO authenticated USING (bucket_id = 'customer-reports' AND (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'manager')));