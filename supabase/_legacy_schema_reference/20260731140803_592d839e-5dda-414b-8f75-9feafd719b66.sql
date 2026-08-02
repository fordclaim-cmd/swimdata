CREATE TABLE public.employee_payments (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  amount numeric(12,2) not null default 0,
  paid_on date not null default current_date,
  method text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_payments TO authenticated;
GRANT ALL ON public.employee_payments TO service_role;

ALTER TABLE public.employee_payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "HR can view employee payments" ON public.employee_payments
  FOR SELECT TO authenticated USING (public.has_hr_access(auth.uid()));
CREATE POLICY "HR can insert employee payments" ON public.employee_payments
  FOR INSERT TO authenticated WITH CHECK (public.has_hr_access(auth.uid()));
CREATE POLICY "HR can update employee payments" ON public.employee_payments
  FOR UPDATE TO authenticated USING (public.has_hr_access(auth.uid())) WITH CHECK (public.has_hr_access(auth.uid()));
CREATE POLICY "HR can delete employee payments" ON public.employee_payments
  FOR DELETE TO authenticated USING (public.has_hr_access(auth.uid()));

CREATE INDEX idx_employee_payments_employee ON public.employee_payments(employee_id, paid_on DESC);

CREATE TRIGGER update_employee_payments_updated_at
  BEFORE UPDATE ON public.employee_payments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();