
CREATE TYPE public.customer_status AS ENUM ('lead', 'active', 'archived');

ALTER TABLE public.customers ADD COLUMN status public.customer_status NOT NULL DEFAULT 'active';
ALTER TABLE public.customers ADD COLUMN last_activity_at TIMESTAMPTZ DEFAULT now();
