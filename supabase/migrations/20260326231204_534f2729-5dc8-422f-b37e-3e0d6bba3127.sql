
-- Custom field type enum
CREATE TYPE public.custom_field_type AS ENUM (
  'text', 'long_text', 'number', 'decimal', 'currency', 'date', 'datetime',
  'boolean', 'single_select', 'multi_select', 'user'
);

-- Entity type enum (what entities can have custom fields)
CREATE TYPE public.custom_field_entity AS ENUM ('location', 'customer', 'visit');

-- Custom field definitions
CREATE TABLE public.custom_field_definitions (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_type custom_field_entity NOT NULL,
  field_type custom_field_type NOT NULL,
  internal_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT,
  is_required BOOLEAN NOT NULL DEFAULT false,
  default_value TEXT,
  options JSONB, -- for select/multi-select: ["Option A","Option B"]
  validation_rules JSONB, -- e.g. {"min":0,"max":100}
  is_filterable BOOLEAN NOT NULL DEFAULT true,
  is_sortable BOOLEAN NOT NULL DEFAULT true,
  is_groupable BOOLEAN NOT NULL DEFAULT false,
  is_summable BOOLEAN NOT NULL DEFAULT false,
  is_chartable BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(entity_type, internal_name)
);

-- Custom field values
CREATE TABLE public.custom_field_values (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  field_id UUID NOT NULL REFERENCES public.custom_field_definitions(id) ON DELETE CASCADE,
  entity_id UUID NOT NULL,
  value_text TEXT,
  value_number NUMERIC,
  value_boolean BOOLEAN,
  value_date DATE,
  value_datetime TIMESTAMPTZ,
  value_json JSONB, -- for multi-select
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(field_id, entity_id)
);

-- RLS
ALTER TABLE public.custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_field_values ENABLE ROW LEVEL SECURITY;

-- Definitions: admins full, authenticated read
CREATE POLICY "Admins can manage custom field definitions" ON public.custom_field_definitions
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'))
  WITH CHECK (has_role(auth.uid(), 'admin'));

CREATE POLICY "Authenticated can view custom field definitions" ON public.custom_field_definitions
  FOR SELECT TO authenticated
  USING (true);

-- Values: admins full, authenticated read/write own entity values
CREATE POLICY "Admins can manage custom field values" ON public.custom_field_values
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'))
  WITH CHECK (has_role(auth.uid(), 'admin'));

CREATE POLICY "Authenticated can view custom field values" ON public.custom_field_values
  FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "Authenticated can insert custom field values" ON public.custom_field_values
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "Authenticated can update custom field values" ON public.custom_field_values
  FOR UPDATE TO authenticated
  USING (auth.uid() IS NOT NULL);

-- Triggers for updated_at
CREATE TRIGGER update_custom_field_definitions_updated_at
  BEFORE UPDATE ON public.custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_custom_field_values_updated_at
  BEFORE UPDATE ON public.custom_field_values
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
