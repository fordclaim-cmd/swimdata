
-- Prevent duplicate customer names (case-insensitive)
CREATE UNIQUE INDEX idx_customers_unique_name ON public.customers (lower(trim(name)));

-- Prevent duplicate location addresses (case-insensitive)
CREATE UNIQUE INDEX idx_locations_unique_address ON public.locations (lower(trim(address)));
