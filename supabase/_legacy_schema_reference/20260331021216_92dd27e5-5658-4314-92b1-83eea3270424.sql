
-- Table to track when each user last viewed leads
CREATE TABLE public.lead_seen_at (
  user_id uuid PRIMARY KEY NOT NULL,
  seen_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.lead_seen_at ENABLE ROW LEVEL SECURITY;

-- Users can manage their own row
CREATE POLICY "Users can manage own lead_seen_at"
  ON public.lead_seen_at FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
