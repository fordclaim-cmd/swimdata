
-- OAuth state tokens for CSRF protection
CREATE TABLE public.oauth_state_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  state_token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  used boolean NOT NULL DEFAULT false
);

ALTER TABLE public.oauth_state_tokens ENABLE ROW LEVEL SECURITY;

-- Only service role can manage these (used by edge functions)
CREATE POLICY "Service role can manage oauth state tokens"
  ON public.oauth_state_tokens FOR ALL TO public
  USING (auth.role() = 'service_role'::text)
  WITH CHECK (auth.role() = 'service_role'::text);

-- Auto-cleanup old tokens (older than 15 min)
CREATE OR REPLACE FUNCTION public.cleanup_expired_oauth_tokens()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  DELETE FROM public.oauth_state_tokens
  WHERE created_at < now() - interval '15 minutes';
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_cleanup_oauth_tokens
  AFTER INSERT ON public.oauth_state_tokens
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.cleanup_expired_oauth_tokens();
