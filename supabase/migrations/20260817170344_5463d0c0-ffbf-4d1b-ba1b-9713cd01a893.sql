ALTER TABLE public.custom_field_definitions ADD COLUMN IF NOT EXISTS applies_to_types text[];

-- Allow staff who can see a work order to read/write its custom field values
CREATE POLICY "Staff can view request custom field values"
ON public.custom_field_values FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.requests r WHERE r.id = custom_field_values.entity_id));

CREATE POLICY "Staff can insert request custom field values"
ON public.custom_field_values FOR INSERT TO authenticated
WITH CHECK (EXISTS (SELECT 1 FROM public.requests r WHERE r.id = custom_field_values.entity_id));

CREATE POLICY "Staff can update request custom field values"
ON public.custom_field_values FOR UPDATE TO authenticated
USING (EXISTS (SELECT 1 FROM public.requests r WHERE r.id = custom_field_values.entity_id))
WITH CHECK (EXISTS (SELECT 1 FROM public.requests r WHERE r.id = custom_field_values.entity_id));