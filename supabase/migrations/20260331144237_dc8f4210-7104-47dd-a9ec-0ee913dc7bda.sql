CREATE TABLE public.document_settings (
  id integer NOT NULL DEFAULT 1 PRIMARY KEY,
  -- Quotes
  quote_refer_as_estimate boolean NOT NULL DEFAULT false,
  quote_show_qty boolean NOT NULL DEFAULT true,
  quote_show_unit_price boolean NOT NULL DEFAULT false,
  quote_show_total_cost boolean NOT NULL DEFAULT true,
  quote_show_totals_footer boolean NOT NULL DEFAULT true,
  quote_show_signature_line boolean NOT NULL DEFAULT false,
  quote_contract_disclaimer text DEFAULT '',
  quote_deposit_language text DEFAULT 'A deposit of {{DEPOSIT_AMOUNT}} will be required to begin.',
  -- Jobs
  job_show_signature_line boolean NOT NULL DEFAULT true,
  job_contract_disclaimer text DEFAULT '',
  -- Invoices
  invoice_show_qty boolean NOT NULL DEFAULT true,
  invoice_show_unit_price boolean NOT NULL DEFAULT false,
  invoice_show_total_cost boolean NOT NULL DEFAULT true,
  invoice_return_stub boolean NOT NULL DEFAULT false,
  invoice_late_stamp boolean NOT NULL DEFAULT true,
  invoice_show_account_balance boolean NOT NULL DEFAULT true,
  invoice_show_paid_date boolean NOT NULL DEFAULT true,
  invoice_contract_disclaimer text DEFAULT '',
  -- Style
  style_header_layout text NOT NULL DEFAULT 'basic',
  style_header_style text NOT NULL DEFAULT 'modern',
  style_logo_size text NOT NULL DEFAULT 'small',
  style_theme_color text NOT NULL DEFAULT 'default',
  style_footer_font_size text NOT NULL DEFAULT '9',
  style_show_company_name boolean NOT NULL DEFAULT true,
  style_show_company_phone boolean NOT NULL DEFAULT true,
  style_show_company_email boolean NOT NULL DEFAULT true,
  style_show_company_website boolean NOT NULL DEFAULT true,
  style_show_client_phone boolean NOT NULL DEFAULT false,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Seed default row
INSERT INTO public.document_settings (id) VALUES (1);

-- RLS
ALTER TABLE public.document_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can manage document settings"
  ON public.document_settings FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Authenticated can view document settings"
  ON public.document_settings FOR SELECT TO authenticated
  USING (true);