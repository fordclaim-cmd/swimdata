ALTER TABLE public.products_services ADD COLUMN IF NOT EXISTS unit_price numeric NOT NULL DEFAULT 0;
UPDATE public.products_services SET unit_price = COALESCE(unit_cost, 0) WHERE unit_price = 0;