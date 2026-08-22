DO $$
DECLARE t text;
DECLARE tbls text[] := ARRAY[
  'customers','locations','route_assignments','jobs','quotes','quote_line_items',
  'invoices','invoice_line_items','expenses','tasks','equipment','water_bodies',
  'chemical_readings','location_photos','customer_contacts','recommended_upgrades',
  'products_services','checklist_templates','checklist_items','employees',
  'custom_field_definitions','custom_field_values','partner_companies','pool_guides',
  'visits','requests','customer_subscriptions','expense_categories'
];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=t AND c.relkind='r') THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS created_by uuid', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS updated_by uuid', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()', t);
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_stamp_actor', t);
      EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor()', t || '_stamp_actor', t);
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_set_updated_at', t);
      EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column()', t || '_set_updated_at', t);
    END IF;
  END LOOP;
END $$;