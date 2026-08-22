-- 1. Per-pool opt-in toggle
ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS send_visit_reports BOOLEAN NOT NULL DEFAULT false;

-- 2. Global template (single row)
CREATE TABLE IF NOT EXISTS public.customer_report_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enabled BOOLEAN NOT NULL DEFAULT true,
  email_subject TEXT NOT NULL DEFAULT 'Your pool service report from {{company_name}}',
  intro_text TEXT NOT NULL DEFAULT 'Hi {{customer_name}}, here''s a summary of the service we performed at your pool today.',
  sign_off TEXT NOT NULL DEFAULT 'Thanks for trusting us with your pool — please reply to this email with any questions.',
  include_notes BOOLEAN NOT NULL DEFAULT true,
  include_photos BOOLEAN NOT NULL DEFAULT true,
  max_inline_photos INT NOT NULL DEFAULT 6,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_report_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone authenticated can read settings"
  ON public.customer_report_settings FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins manage settings"
  ON public.customer_report_settings FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

CREATE TRIGGER trg_customer_report_settings_updated
  BEFORE UPDATE ON public.customer_report_settings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Seed a single default row
INSERT INTO public.customer_report_settings DEFAULT VALUES
ON CONFLICT DO NOTHING;

-- 3. Audit log of sent reports
CREATE TABLE IF NOT EXISTS public.customer_report_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id UUID NOT NULL REFERENCES public.visits(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error_message TEXT,
  token TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crs_visit ON public.customer_report_sends(visit_id);
CREATE INDEX IF NOT EXISTS idx_crs_location ON public.customer_report_sends(location_id);
CREATE INDEX IF NOT EXISTS idx_crs_created ON public.customer_report_sends(created_at DESC);

ALTER TABLE public.customer_report_sends ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins/managers see all sends"
  ON public.customer_report_sends FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));
CREATE POLICY "Agents see their own sends"
  ON public.customer_report_sends FOR SELECT TO authenticated
  USING (sent_by = auth.uid());
CREATE POLICY "Authenticated can insert sends for assigned visits"
  ON public.customer_report_sends FOR INSERT TO authenticated
  WITH CHECK (
    has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'manager'::app_role)
    OR EXISTS (
      SELECT 1 FROM public.visits v
      WHERE v.id = customer_report_sends.visit_id
        AND v.agent_id = auth.uid()
    )
  );
CREATE POLICY "Admins/managers update sends"
  ON public.customer_report_sends FOR UPDATE TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- 4. Magic-link tokens for the public visit report page
CREATE TABLE IF NOT EXISTS public.visit_report_tokens (
  token TEXT PRIMARY KEY,
  visit_id UUID NOT NULL REFERENCES public.visits(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vrt_visit ON public.visit_report_tokens(visit_id);

ALTER TABLE public.visit_report_tokens ENABLE ROW LEVEL SECURITY;
-- No client-side policies: only Edge Functions (service role) read/write tokens.