CREATE POLICY "Agents can delete own visits"
ON public.visits
FOR DELETE
USING (agent_id = auth.uid());