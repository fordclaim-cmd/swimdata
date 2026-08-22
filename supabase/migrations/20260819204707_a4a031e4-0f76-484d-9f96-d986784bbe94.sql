DROP TRIGGER IF EXISTS prevent_duplicate_customer_contact ON public.customers;
DROP TRIGGER IF EXISTS trg_prevent_duplicate_customer_contact ON public.customers;
DROP FUNCTION IF EXISTS public.prevent_duplicate_customer_contact() CASCADE;
DROP INDEX IF EXISTS public.customers_email_unique_ci;
DROP INDEX IF EXISTS public.customers_phone_unique_active;
DROP INDEX IF EXISTS public.customers_email_unique_active;