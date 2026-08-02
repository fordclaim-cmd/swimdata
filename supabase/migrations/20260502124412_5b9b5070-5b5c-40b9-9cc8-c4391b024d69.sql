
ALTER TABLE public.customer_report_sends
  ADD COLUMN IF NOT EXISTS is_draft BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS draft_subject TEXT,
  ADD COLUMN IF NOT EXISTS draft_body_override TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_customer_report_sends_drafts
  ON public.customer_report_sends (is_draft, created_at DESC)
  WHERE is_draft = true;

DROP TRIGGER IF EXISTS trg_customer_report_sends_updated_at ON public.customer_report_sends;
CREATE TRIGGER trg_customer_report_sends_updated_at
  BEFORE UPDATE ON public.customer_report_sends
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Allow admins/managers to delete draft sends (discard)
DROP POLICY IF EXISTS "Admins/managers can delete draft sends" ON public.customer_report_sends;
CREATE POLICY "Admins/managers can delete draft sends"
ON public.customer_report_sends
FOR DELETE
TO authenticated
USING (
  is_draft = true
  AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
);
