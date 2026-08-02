
CREATE TABLE public.job_team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, agent_id)
);

CREATE INDEX idx_job_team_members_job_id ON public.job_team_members(job_id);
CREATE INDEX idx_job_team_members_agent_id ON public.job_team_members(agent_id);

ALTER TABLE public.job_team_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can view job team members"
  ON public.job_team_members FOR SELECT TO authenticated USING (true);

CREATE POLICY "Admins and managers can manage job team members"
  ON public.job_team_members FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));
