
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION public.has_hr_access(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_role(_user_id, 'admin'::app_role)
      OR public.has_role(_user_id, 'hr'::app_role);
$$;

CREATE TABLE public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  preferred_name text,
  email text,
  phone text,
  title text,
  department text,
  employment_type text NOT NULL DEFAULT 'w2',
  status text NOT NULL DEFAULT 'active',
  hire_date date,
  termination_date date,
  pay_rate numeric(10,2),
  pay_type text,
  address text,
  city text,
  state text,
  zip text,
  emergency_contact_name text,
  emergency_contact_phone text,
  emergency_contact_relationship text,
  date_of_birth_encrypted bytea,
  ssn_encrypted bytea,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_employees_status ON public.employees(status);
CREATE INDEX idx_employees_user_id ON public.employees(user_id);
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;

CREATE POLICY "HR/Admin view employees" ON public.employees FOR SELECT TO authenticated USING (public.has_hr_access(auth.uid()));
CREATE POLICY "HR/Admin insert employees" ON public.employees FOR INSERT TO authenticated WITH CHECK (public.has_hr_access(auth.uid()));
CREATE POLICY "HR/Admin update employees" ON public.employees FOR UPDATE TO authenticated USING (public.has_hr_access(auth.uid()));
CREATE POLICY "Admin delete employees" ON public.employees FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::app_role));
CREATE TRIGGER employees_updated_at BEFORE UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.hr_document_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  category text,
  body_html text,
  source_file_path text,
  source_mime_type text,
  merge_fields jsonb DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.hr_document_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "HR/Admin manage templates" ON public.hr_document_templates FOR ALL TO authenticated USING (public.has_hr_access(auth.uid())) WITH CHECK (public.has_hr_access(auth.uid()));
CREATE TRIGGER hr_templates_updated_at BEFORE UPDATE ON public.hr_document_templates FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.hr_employee_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  template_id uuid REFERENCES public.hr_document_templates(id) ON DELETE SET NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  file_path text,
  rendered_html text,
  merge_data jsonb,
  sent_at timestamptz,
  signed_at timestamptz,
  sent_by uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_hr_emp_docs_employee ON public.hr_employee_documents(employee_id);
ALTER TABLE public.hr_employee_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "HR/Admin manage employee docs" ON public.hr_employee_documents FOR ALL TO authenticated USING (public.has_hr_access(auth.uid())) WITH CHECK (public.has_hr_access(auth.uid()));
CREATE TRIGGER hr_emp_docs_updated_at BEFORE UPDATE ON public.hr_employee_documents FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO storage.buckets (id, name, public) VALUES ('hr-documents', 'hr-documents', false) ON CONFLICT (id) DO NOTHING;

CREATE POLICY "HR/Admin read hr-documents" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'hr-documents' AND public.has_hr_access(auth.uid()));
CREATE POLICY "HR/Admin upload hr-documents" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'hr-documents' AND public.has_hr_access(auth.uid()));
CREATE POLICY "HR/Admin update hr-documents" ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = 'hr-documents' AND public.has_hr_access(auth.uid()));
CREATE POLICY "HR/Admin delete hr-documents" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'hr-documents' AND public.has_hr_access(auth.uid()));
