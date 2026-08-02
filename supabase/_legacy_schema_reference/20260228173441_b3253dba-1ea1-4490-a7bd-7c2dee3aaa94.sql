-- Allow authenticated users to insert customers
CREATE POLICY "Agents can insert customers"
ON public.customers
FOR INSERT
WITH CHECK (auth.uid() IS NOT NULL);

-- Allow authenticated users to insert locations
CREATE POLICY "Agents can insert locations"
ON public.locations
FOR INSERT
WITH CHECK (auth.uid() IS NOT NULL);