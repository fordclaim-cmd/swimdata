
CREATE TABLE public.company_settings (
  id integer PRIMARY KEY DEFAULT 1,
  company_name text NOT NULL DEFAULT '',
  phone text DEFAULT '',
  email text DEFAULT '',
  website text DEFAULT '',
  street1 text DEFAULT '',
  street2 text DEFAULT '',
  city text DEFAULT '',
  state text DEFAULT '',
  zip text DEFAULT '',
  country text DEFAULT 'United States',
  tax_name text DEFAULT 'Sales Tax',
  tax_id text DEFAULT '',
  tax_rate numeric DEFAULT 0,
  date_format text DEFAULT 'MM/DD/YYYY',
  time_format text DEFAULT '12h',
  first_day text DEFAULT 'sunday',
  business_hours jsonb DEFAULT '[{"day":"Sunday","open":"","close":"","closed":true},{"day":"Monday","open":"9:00 AM","close":"5:00 PM","closed":false},{"day":"Tuesday","open":"9:00 AM","close":"5:00 PM","closed":false},{"day":"Wednesday","open":"9:00 AM","close":"5:00 PM","closed":false},{"day":"Thursday","open":"9:00 AM","close":"5:00 PM","closed":false},{"day":"Friday","open":"9:00 AM","close":"5:00 PM","closed":false},{"day":"Saturday","open":"","close":"","closed":true}]'::jsonb,
  updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can manage company settings"
  ON public.company_settings FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Authenticated can view company settings"
  ON public.company_settings FOR SELECT
  TO authenticated
  USING (true);

INSERT INTO public.company_settings (id, company_name, phone)
VALUES (1, 'Florida''s Best Pools', '904-447-7505')
ON CONFLICT (id) DO NOTHING;
