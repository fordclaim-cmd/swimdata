-- 1) Lock down training_quiz_attempts: drop client INSERT; only the SECURITY DEFINER
--    submit_quiz_attempt RPC (which runs as definer) and service_role may insert.
DROP POLICY IF EXISTS "Users can insert their own attempts" ON public.training_quiz_attempts;
DROP POLICY IF EXISTS "Users can insert own attempts" ON public.training_quiz_attempts;
DROP POLICY IF EXISTS "Insert own quiz attempts" ON public.training_quiz_attempts;
DROP POLICY IF EXISTS "training_quiz_attempts_insert" ON public.training_quiz_attempts;
DROP POLICY IF EXISTS "Users can insert their own quiz attempts" ON public.training_quiz_attempts;

CREATE POLICY "Only service role can insert quiz attempts"
  ON public.training_quiz_attempts
  FOR INSERT
  TO service_role
  WITH CHECK (true);

-- 2) Add RLS on realtime.messages so only authenticated users may subscribe.
--    The app only uses postgres_changes; underlying table RLS still gates row visibility.
ALTER TABLE IF EXISTS realtime.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated can receive realtime" ON realtime.messages;
CREATE POLICY "Authenticated can receive realtime"
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (true);