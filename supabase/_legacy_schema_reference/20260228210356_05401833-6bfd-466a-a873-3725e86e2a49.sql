
-- Add gate_code and pet_info to locations
ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS gate_code text;
ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS pet_info text;
ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS pool_type text;
ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS pool_surface text;
ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS chemical_preferences text;

-- Equipment table
CREATE TABLE public.equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  name text NOT NULL,
  brand text,
  model text,
  serial_number text,
  install_date date,
  condition text,
  photo_url text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.equipment ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated can view equipment" ON public.equipment FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins can manage equipment" ON public.equipment FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Agents can insert equipment" ON public.equipment FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);
CREATE POLICY "Agents can update equipment" ON public.equipment FOR UPDATE TO authenticated USING (auth.uid() IS NOT NULL);

-- Chemical Readings table
CREATE TABLE public.chemical_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES public.visits(id) ON DELETE SET NULL,
  reading_date date NOT NULL DEFAULT CURRENT_DATE,
  free_chlorine numeric,
  total_chlorine numeric,
  ph numeric,
  alkalinity numeric,
  calcium_hardness numeric,
  cya numeric,
  tds numeric,
  salt_level numeric,
  water_temperature numeric,
  notes text,
  recorded_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chemical_readings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated can view readings" ON public.chemical_readings FOR SELECT TO authenticated USING (true);
CREATE POLICY "Agents can insert readings" ON public.chemical_readings FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);
CREATE POLICY "Admins can manage readings" ON public.chemical_readings FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- Location Photos table
CREATE TABLE public.location_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  photo_url text NOT NULL,
  caption text,
  category text DEFAULT 'general',
  uploaded_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.location_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated can view photos" ON public.location_photos FOR SELECT TO authenticated USING (true);
CREATE POLICY "Agents can insert photos" ON public.location_photos FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);
CREATE POLICY "Admins can manage photos" ON public.location_photos FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- Checklist Templates table
CREATE TABLE public.checklist_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  location_id uuid REFERENCES public.locations(id) ON DELETE CASCADE,
  visit_type text,
  is_global boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.checklist_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated can view templates" ON public.checklist_templates FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins can manage templates" ON public.checklist_templates FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Agents can insert templates" ON public.checklist_templates FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);

-- Checklist Items table
CREATE TABLE public.checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.checklist_templates(id) ON DELETE CASCADE,
  label text NOT NULL,
  requires_photo boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.checklist_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated can view items" ON public.checklist_items FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins can manage items" ON public.checklist_items FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Agents can insert items" ON public.checklist_items FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);

-- Storage bucket for location/equipment photos
INSERT INTO storage.buckets (id, name, public) VALUES ('location-photos', 'location-photos', true) ON CONFLICT DO NOTHING;
CREATE POLICY "Anyone can read location photos" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'location-photos');
CREATE POLICY "Authenticated can upload location photos" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'location-photos');
CREATE POLICY "Admins can delete location photos" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'location-photos' AND public.has_role(auth.uid(), 'admin'));
