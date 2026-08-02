
-- 1. Partner companies
CREATE TABLE public.partner_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  contact_email TEXT,
  contact_phone TEXT,
  notes TEXT,
  default_rev_share_type TEXT NOT NULL DEFAULT 'percent' CHECK (default_rev_share_type IN ('flat', 'percent')),
  default_rev_share_value NUMERIC NOT NULL DEFAULT 10,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.partner_companies ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER update_partner_companies_updated_at
  BEFORE UPDATE ON public.partner_companies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 2. Partner users
CREATE TABLE public.partner_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE,
  partner_company_id UUID NOT NULL REFERENCES public.partner_companies(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_partner_users_user_id ON public.partner_users(user_id);
CREATE INDEX idx_partner_users_company_id ON public.partner_users(partner_company_id);

ALTER TABLE public.partner_users ENABLE ROW LEVEL SECURITY;

-- Security definer to find a user's partner company without recursion
CREATE OR REPLACE FUNCTION public.get_user_partner_company(_user_id UUID)
RETURNS UUID
LANGUAGE SQL
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT partner_company_id FROM public.partner_users WHERE user_id = _user_id LIMIT 1;
$$;

-- Now policies that reference partner_users / get_user_partner_company
CREATE POLICY "Admins manage partner companies" ON public.partner_companies
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Managers view partner companies" ON public.partner_companies
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Partner users view their own company" ON public.partner_companies
  FOR SELECT TO authenticated
  USING (id = public.get_user_partner_company(auth.uid()));

CREATE POLICY "Admins manage partner users" ON public.partner_users
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Managers view partner users" ON public.partner_users
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Partner sees own membership" ON public.partner_users
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- 3. Referral fields on quotes / jobs / invoices
ALTER TABLE public.quotes
  ADD COLUMN partner_company_id UUID REFERENCES public.partner_companies(id) ON DELETE SET NULL,
  ADD COLUMN rev_share_type TEXT CHECK (rev_share_type IN ('flat', 'percent')),
  ADD COLUMN rev_share_value NUMERIC;

ALTER TABLE public.jobs
  ADD COLUMN partner_company_id UUID REFERENCES public.partner_companies(id) ON DELETE SET NULL,
  ADD COLUMN rev_share_type TEXT CHECK (rev_share_type IN ('flat', 'percent')),
  ADD COLUMN rev_share_value NUMERIC;

ALTER TABLE public.invoices
  ADD COLUMN partner_company_id UUID REFERENCES public.partner_companies(id) ON DELETE SET NULL,
  ADD COLUMN rev_share_type TEXT CHECK (rev_share_type IN ('flat', 'percent')),
  ADD COLUMN rev_share_value NUMERIC;

CREATE INDEX idx_quotes_partner_company ON public.quotes(partner_company_id) WHERE partner_company_id IS NOT NULL;
CREATE INDEX idx_jobs_partner_company ON public.jobs(partner_company_id) WHERE partner_company_id IS NOT NULL;
CREATE INDEX idx_invoices_partner_company ON public.invoices(partner_company_id) WHERE partner_company_id IS NOT NULL;

CREATE POLICY "Partners view their referred quotes" ON public.quotes
  FOR SELECT TO authenticated
  USING (partner_company_id IS NOT NULL AND partner_company_id = public.get_user_partner_company(auth.uid()));

CREATE POLICY "Partners view their referred jobs" ON public.jobs
  FOR SELECT TO authenticated
  USING (partner_company_id IS NOT NULL AND partner_company_id = public.get_user_partner_company(auth.uid()));

CREATE POLICY "Partners view their referred invoices" ON public.invoices
  FOR SELECT TO authenticated
  USING (partner_company_id IS NOT NULL AND partner_company_id = public.get_user_partner_company(auth.uid()));

-- 4. Partner lead submissions
CREATE TABLE public.partner_lead_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_company_id UUID NOT NULL REFERENCES public.partner_companies(id) ON DELETE CASCADE,
  submitted_by UUID,
  customer_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted', 'archived')),
  converted_customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_partner_leads_company ON public.partner_lead_submissions(partner_company_id);
CREATE INDEX idx_partner_leads_status ON public.partner_lead_submissions(status);

ALTER TABLE public.partner_lead_submissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage partner leads" ON public.partner_lead_submissions
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Managers view partner leads" ON public.partner_lead_submissions
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Partners view their own leads" ON public.partner_lead_submissions
  FOR SELECT TO authenticated
  USING (partner_company_id = public.get_user_partner_company(auth.uid()));

CREATE POLICY "Partners submit leads for their company" ON public.partner_lead_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    partner_company_id = public.get_user_partner_company(auth.uid())
    AND submitted_by = auth.uid()
  );

CREATE TRIGGER update_partner_lead_submissions_updated_at
  BEFORE UPDATE ON public.partner_lead_submissions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 5. Partner payouts
CREATE TABLE public.partner_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_company_id UUID NOT NULL REFERENCES public.partner_companies(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  invoice_amount_paid INTEGER NOT NULL DEFAULT 0,
  rev_share_type TEXT NOT NULL CHECK (rev_share_type IN ('flat', 'percent')),
  rev_share_value NUMERIC NOT NULL,
  amount_owed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'owed' CHECK (status IN ('owed', 'paid', 'cancelled')),
  paid_at TIMESTAMPTZ,
  paid_by UUID,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (invoice_id)
);

CREATE INDEX idx_partner_payouts_company ON public.partner_payouts(partner_company_id);
CREATE INDEX idx_partner_payouts_status ON public.partner_payouts(status);

ALTER TABLE public.partner_payouts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage partner payouts" ON public.partner_payouts
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Managers view partner payouts" ON public.partner_payouts
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Partners view their own payouts" ON public.partner_payouts
  FOR SELECT TO authenticated
  USING (partner_company_id = public.get_user_partner_company(auth.uid()));

CREATE TRIGGER update_partner_payouts_updated_at
  BEFORE UPDATE ON public.partner_payouts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 6. Auto-create payout when an invoice with a partner is paid
CREATE OR REPLACE FUNCTION public.handle_partner_invoice_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_share_type TEXT;
  v_share_value NUMERIC;
  v_amount_owed INTEGER;
BEGIN
  IF NEW.partner_company_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.status <> 'paid' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'paid' THEN
    RETURN NEW;
  END IF;

  IF NEW.rev_share_type IS NOT NULL AND NEW.rev_share_value IS NOT NULL THEN
    v_share_type := NEW.rev_share_type;
    v_share_value := NEW.rev_share_value;
  ELSE
    SELECT default_rev_share_type, default_rev_share_value
      INTO v_share_type, v_share_value
      FROM public.partner_companies
      WHERE id = NEW.partner_company_id;
  END IF;

  IF v_share_type IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_share_type = 'flat' THEN
    v_amount_owed := ROUND(v_share_value * 100)::INTEGER;
  ELSE
    v_amount_owed := ROUND(NEW.amount_paid * (v_share_value / 100.0))::INTEGER;
  END IF;

  INSERT INTO public.partner_payouts (
    partner_company_id, invoice_id, invoice_amount_paid,
    rev_share_type, rev_share_value, amount_owed, status
  ) VALUES (
    NEW.partner_company_id, NEW.id, NEW.amount_paid,
    v_share_type, v_share_value, GREATEST(v_amount_owed, 0), 'owed'
  )
  ON CONFLICT (invoice_id) DO UPDATE
    SET invoice_amount_paid = EXCLUDED.invoice_amount_paid,
        rev_share_type = EXCLUDED.rev_share_type,
        rev_share_value = EXCLUDED.rev_share_value,
        amount_owed = EXCLUDED.amount_owed,
        updated_at = now()
    WHERE public.partner_payouts.status = 'owed';

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_partner_invoice_payment
  AFTER INSERT OR UPDATE OF status, amount_paid ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.handle_partner_invoice_payment();
