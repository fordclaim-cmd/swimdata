
ALTER TABLE public.jobs DROP CONSTRAINT jobs_location_id_fkey;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE SET NULL;

ALTER TABLE public.jobs DROP CONSTRAINT jobs_customer_id_fkey;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
