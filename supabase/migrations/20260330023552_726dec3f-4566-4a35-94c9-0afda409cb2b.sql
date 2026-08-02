-- Drop existing SELECT policy and replace with one that includes managers and handles NULL assigned_agent_id
DROP POLICY IF EXISTS "Agents can view assigned jobs" ON jobs;

CREATE POLICY "Authenticated users can view jobs"
ON jobs
FOR SELECT
TO authenticated
USING (
  assigned_agent_id = auth.uid()
  OR assigned_agent_id IS NULL
  OR has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);

-- Also fix UPDATE policy to include managers
DROP POLICY IF EXISTS "Agents can update assigned jobs" ON jobs;

CREATE POLICY "Agents and managers can update jobs"
ON jobs
FOR UPDATE
TO authenticated
USING (
  assigned_agent_id = auth.uid()
  OR has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);

-- Fix INSERT policy to include managers
DROP POLICY IF EXISTS "Agents can insert jobs" ON jobs;

CREATE POLICY "Authenticated users can insert jobs"
ON jobs
FOR INSERT
TO authenticated
WITH CHECK (
  assigned_agent_id = auth.uid()
  OR assigned_agent_id IS NULL
  OR has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
);