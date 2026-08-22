
CREATE TYPE public.job_status AS ENUM ('pending', 'scheduled', 'in_progress', 'completed', 'cancelled', 'on_hold');
CREATE TYPE public.job_priority AS ENUM ('low', 'normal', 'high', 'urgent');

CREATE TABLE public.jobs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  customer_id UUID REFERENCES public.customers(id),
  location_id UUID REFERENCES public.locations(id),
  assigned_agent_id UUID,
  job_type public.visit_type NOT NULL DEFAULT 'repair',
  status public.job_status NOT NULL DEFAULT 'pending',
  priority public.job_priority NOT NULL DEFAULT 'normal',
  scheduled_date DATE,
  scheduled_time TIME,
  completed_at TIMESTAMPTZ,
  estimated_cost NUMERIC,
  actual_cost NUMERIC,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can manage all jobs" ON public.jobs FOR ALL USING (has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Agents can view assigned jobs" ON public.jobs FOR SELECT USING (assigned_agent_id = auth.uid() OR has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Agents can update assigned jobs" ON public.jobs FOR UPDATE USING (assigned_agent_id = auth.uid());
CREATE POLICY "Agents can insert jobs" ON public.jobs FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

CREATE TRIGGER update_jobs_updated_at BEFORE UPDATE ON public.jobs FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
