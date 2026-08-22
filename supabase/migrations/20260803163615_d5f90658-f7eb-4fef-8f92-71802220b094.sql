CREATE TABLE public.water_bodies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  name text NOT NULL,
  pool_type text,
  pool_surface text,
  pool_size text,
  notes text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.water_bodies TO authenticated;
GRANT ALL ON public.water_bodies TO service_role;

ALTER TABLE public.water_bodies ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view assigned water bodies" ON public.water_bodies
  FOR SELECT TO authenticated USING (public.can_access_location(location_id));
CREATE POLICY "Agents can insert assigned water bodies" ON public.water_bodies
  FOR INSERT TO authenticated WITH CHECK (public.can_access_location(location_id));
CREATE POLICY "Agents can update assigned water bodies" ON public.water_bodies
  FOR UPDATE TO authenticated USING (public.can_access_location(location_id));
CREATE POLICY "Admins can manage water bodies" ON public.water_bodies
  FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Managers can manage water bodies" ON public.water_bodies
  FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));

CREATE INDEX idx_water_bodies_location ON public.water_bodies(location_id);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.water_bodies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.equipment ADD COLUMN water_body_id uuid REFERENCES public.water_bodies(id) ON DELETE SET NULL;
ALTER TABLE public.chemical_readings ADD COLUMN water_body_id uuid REFERENCES public.water_bodies(id) ON DELETE SET NULL;
ALTER TABLE public.location_photos ADD COLUMN water_body_id uuid REFERENCES public.water_bodies(id) ON DELETE SET NULL;

CREATE INDEX idx_equipment_water_body ON public.equipment(water_body_id);
CREATE INDEX idx_chemical_readings_water_body ON public.chemical_readings(water_body_id);
CREATE INDEX idx_location_photos_water_body ON public.location_photos(water_body_id);