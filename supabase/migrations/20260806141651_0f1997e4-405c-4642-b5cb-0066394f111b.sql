CREATE TABLE public.customer_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_customer_comments_customer ON public.customer_comments(customer_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_comments TO authenticated;
GRANT ALL ON public.customer_comments TO service_role;

ALTER TABLE public.customer_comments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated can read customer comments"
ON public.customer_comments FOR SELECT TO authenticated USING (true);

CREATE POLICY "Users can add their own comments"
ON public.customer_comments FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can edit their own comments"
ON public.customer_comments FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users delete own comments or staff delete any"
ON public.customer_comments FOR DELETE TO authenticated
USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'));

CREATE TRIGGER update_customer_comments_updated_at
BEFORE UPDATE ON public.customer_comments
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();