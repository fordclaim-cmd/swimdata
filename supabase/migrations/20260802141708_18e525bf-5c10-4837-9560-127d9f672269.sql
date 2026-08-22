-- 1. Replace blanket reporter read policy with an explicit allow-list
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT schemaname, tablename FROM pg_policies
    WHERE schemaname = 'public' AND policyname = 'Reporters can read all'
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', 'Reporters can read all', r.schemaname, r.tablename);
  END LOOP;
END $$;

DO $$
DECLARE t text;
  allowed text[] := ARRAY[
    'customers','locations','visits','jobs','job_team_members','requests',
    'invoices','invoice_line_items','invoice_locations',
    'quotes','quote_line_items','expenses','expense_categories',
    'chemical_readings','visit_qa_results','route_assignments',
    'products_services','profiles','equipment','recommended_upgrades',
    'checklist_items','checklist_templates','partner_payouts','partner_companies'
  ];
BEGIN
  FOREACH t IN ARRAY allowed LOOP
    IF EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t AND c.relrowsecurity
    ) THEN
      EXECUTE format(
        'CREATE POLICY "Reporters can read reporting data" ON public.%I FOR SELECT TO authenticated USING (public.has_role(auth.uid(), ''reporter''::app_role))',
        t
      );
    END IF;
  END LOOP;
END $$;

-- 2. Protect financial history from cascading customer deletes
ALTER TABLE public.invoices DROP CONSTRAINT invoices_customer_id_fkey;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.quotes DROP CONSTRAINT quotes_customer_id_fkey;
ALTER TABLE public.quotes ADD CONSTRAINT quotes_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.customer_payment_methods DROP CONSTRAINT customer_payment_methods_customer_id_fkey;
ALTER TABLE public.customer_payment_methods ADD CONSTRAINT customer_payment_methods_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.customer_subscriptions DROP CONSTRAINT customer_subscriptions_customer_id_fkey;
ALTER TABLE public.customer_subscriptions ADD CONSTRAINT customer_subscriptions_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

ALTER TABLE public.recurring_invoice_configs DROP CONSTRAINT recurring_invoice_configs_customer_id_fkey;
ALTER TABLE public.recurring_invoice_configs ADD CONSTRAINT recurring_invoice_configs_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

-- 3. Allow multiple distinctly-named water bodies at one address
DROP INDEX IF EXISTS public.idx_locations_unique_address;
CREATE UNIQUE INDEX idx_locations_unique_address_name
  ON public.locations (lower(trim(address)), lower(coalesce(trim(name), '')));

-- 4. Money sanity checks
ALTER TABLE public.invoices ADD CONSTRAINT invoices_amount_paid_nonneg CHECK (amount_paid >= 0) NOT VALID;
ALTER TABLE public.invoices VALIDATE CONSTRAINT invoices_amount_paid_nonneg;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_amount_due_nonneg CHECK (amount_due >= 0) NOT VALID;
ALTER TABLE public.invoices VALIDATE CONSTRAINT invoices_amount_due_nonneg;