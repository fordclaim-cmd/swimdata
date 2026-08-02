
-- Automation sequences (e.g., "Late Invoice Reminders")
CREATE TABLE public.automation_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  trigger_type text NOT NULL DEFAULT 'invoice_overdue',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Individual steps in a sequence
CREATE TABLE public.automation_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES public.automation_sequences(id) ON DELETE CASCADE,
  step_order integer NOT NULL DEFAULT 0,
  delay_days integer NOT NULL DEFAULT 0,
  delay_reference text NOT NULL DEFAULT 'due_date',
  channel text NOT NULL DEFAULT 'email',
  subject text,
  body_template text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Track which invoices/customers are enrolled in a sequence
CREATE TABLE public.automation_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES public.automation_sequences(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  invoice_id uuid REFERENCES public.invoices(id) ON DELETE CASCADE,
  current_step_order integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  last_step_sent_at timestamptz,
  cancelled_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX idx_automation_steps_sequence ON public.automation_steps(sequence_id, step_order);
CREATE INDEX idx_automation_enrollments_status ON public.automation_enrollments(status, sequence_id);
CREATE INDEX idx_automation_enrollments_invoice ON public.automation_enrollments(invoice_id);

-- RLS
ALTER TABLE public.automation_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automation_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automation_enrollments ENABLE ROW LEVEL SECURITY;

-- Only admins can manage sequences and steps
CREATE POLICY "Admins can manage sequences" ON public.automation_sequences FOR ALL TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
CREATE POLICY "Authenticated can view sequences" ON public.automation_sequences FOR SELECT TO authenticated USING (true);

CREATE POLICY "Admins can manage steps" ON public.automation_steps FOR ALL TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
CREATE POLICY "Authenticated can view steps" ON public.automation_steps FOR SELECT TO authenticated USING (true);

CREATE POLICY "Admins can manage enrollments" ON public.automation_enrollments FOR ALL TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
CREATE POLICY "Authenticated can view enrollments" ON public.automation_enrollments FOR SELECT TO authenticated USING (true);

-- Updated_at triggers
CREATE TRIGGER update_automation_sequences_updated_at BEFORE UPDATE ON public.automation_sequences FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_automation_steps_updated_at BEFORE UPDATE ON public.automation_steps FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_automation_enrollments_updated_at BEFORE UPDATE ON public.automation_enrollments FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
