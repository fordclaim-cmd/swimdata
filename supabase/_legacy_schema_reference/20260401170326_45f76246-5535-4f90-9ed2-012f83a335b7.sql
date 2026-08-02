-- Add auto-incrementing job_number to jobs table
ALTER TABLE public.jobs ADD COLUMN job_number integer NOT NULL DEFAULT nextval(pg_catalog.pg_get_serial_sequence('invoices', 'invoice_number'));

-- Create a dedicated sequence for job numbers
CREATE SEQUENCE public.jobs_job_number_seq START WITH 1;
ALTER TABLE public.jobs ALTER COLUMN job_number SET DEFAULT nextval('public.jobs_job_number_seq');

-- Unique constraint on job_number
ALTER TABLE public.jobs ADD CONSTRAINT jobs_job_number_unique UNIQUE (job_number);