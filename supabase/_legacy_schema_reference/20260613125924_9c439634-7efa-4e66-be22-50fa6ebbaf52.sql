CREATE TABLE public.call_intelligence_reports (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  report_date DATE NOT NULL,
  title TEXT NOT NULL,
  summary_md TEXT NOT NULL,
  metadata JSONB,
  source TEXT DEFAULT 'claude',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_call_intel_reports_date ON public.call_intelligence_reports(report_date DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_intelligence_reports TO authenticated;
GRANT ALL ON public.call_intelligence_reports TO service_role;

ALTER TABLE public.call_intelligence_reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view reports"
  ON public.call_intelligence_reports FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE POLICY "Admins and managers can insert reports"
  ON public.call_intelligence_reports FOR INSERT
  TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE POLICY "Admins and managers can update reports"
  ON public.call_intelligence_reports FOR UPDATE
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE POLICY "Admins can delete reports"
  ON public.call_intelligence_reports FOR DELETE
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER update_call_intel_reports_updated_at
  BEFORE UPDATE ON public.call_intelligence_reports
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();