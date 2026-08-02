CREATE TABLE public.visit_qa_results (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  visit_id UUID NOT NULL UNIQUE REFERENCES public.visits(id) ON DELETE CASCADE,
  location_id UUID REFERENCES public.locations(id) ON DELETE SET NULL,
  photo_count INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  overall_score INTEGER,
  water_clarity TEXT,
  visible_debris BOOLEAN,
  debris_severity TEXT,
  equipment_issues JSONB DEFAULT '[]'::jsonb,
  test_strip_detected BOOLEAN DEFAULT false,
  test_strip_readings JSONB,
  flags JSONB DEFAULT '[]'::jsonb,
  tech_coaching_notes TEXT,
  raw_response JSONB,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  dismissed_at TIMESTAMP WITH TIME ZONE,
  dismissed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  dismissed_reason TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX idx_visit_qa_results_visit ON public.visit_qa_results(visit_id);
CREATE INDEX idx_visit_qa_results_location ON public.visit_qa_results(location_id);
CREATE INDEX idx_visit_qa_results_score ON public.visit_qa_results(overall_score);

GRANT SELECT, UPDATE ON public.visit_qa_results TO authenticated;
GRANT ALL ON public.visit_qa_results TO service_role;

ALTER TABLE public.visit_qa_results ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view all QA"
  ON public.visit_qa_results FOR SELECT
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.has_role(auth.uid(), 'manager'::app_role)
  );

CREATE POLICY "Agents can view QA for own visits"
  ON public.visit_qa_results FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.visits v
      WHERE v.id = visit_qa_results.visit_id
        AND v.agent_id = auth.uid()
    )
  );

CREATE POLICY "Admins and managers can update QA"
  ON public.visit_qa_results FOR UPDATE
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.has_role(auth.uid(), 'manager'::app_role)
  );

CREATE TRIGGER update_visit_qa_results_updated_at
  BEFORE UPDATE ON public.visit_qa_results
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();