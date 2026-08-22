CREATE TABLE public.request_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE INDEX idx_request_comments_request ON public.request_comments(request_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.request_comments TO authenticated;
GRANT ALL ON public.request_comments TO service_role;

ALTER TABLE public.request_comments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can read work order notes"
ON public.request_comments FOR SELECT TO authenticated USING (true);

CREATE POLICY "Users add their own work order notes"
ON public.request_comments FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users edit their own work order notes"
ON public.request_comments FOR UPDATE TO authenticated
USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users delete their own work order notes"
ON public.request_comments FOR DELETE TO authenticated
USING (user_id = auth.uid());

CREATE TRIGGER update_request_comments_updated_at
BEFORE UPDATE ON public.request_comments
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER request_comments_stamp_actor
BEFORE INSERT OR UPDATE ON public.request_comments
FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();