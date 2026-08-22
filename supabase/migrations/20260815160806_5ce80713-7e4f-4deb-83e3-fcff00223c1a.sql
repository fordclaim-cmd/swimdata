-- Equipment Audit module: data model
CREATE TABLE public.equipment_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  water_body_id uuid REFERENCES public.water_bodies(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft',
  pool_shape text,
  length_ft numeric,
  width_ft numeric,
  diameter_ft numeric,
  shallow_depth_ft numeric,
  deep_depth_ft numeric,
  volume_gal integer,
  turnover_hours numeric NOT NULL DEFAULT 8,
  pump_flow_gpm numeric,
  suction_pipe_inches numeric,
  return_pipe_inches numeric,
  pipe_material text NOT NULL DEFAULT 'pvc_sch40',
  filter_media text,
  filter_area_sqft numeric,
  heater_btu integer,
  sizing_results jsonb NOT NULL DEFAULT '{}'::jsonb,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  forecast jsonb NOT NULL DEFAULT '[]'::jsonb,
  finalized_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT equipment_audits_status_chk CHECK (status IN ('draft','in_review','finalized'))
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment_audits TO authenticated;
GRANT ALL ON public.equipment_audits TO service_role;
ALTER TABLE public.equipment_audits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff can view audits" ON public.equipment_audits FOR SELECT TO authenticated USING (public.can_access_location(location_id));
CREATE POLICY "Staff can create audits" ON public.equipment_audits FOR INSERT TO authenticated WITH CHECK (public.can_access_location(location_id));
CREATE POLICY "Staff can update audits" ON public.equipment_audits FOR UPDATE TO authenticated USING (public.can_access_location(location_id));
CREATE POLICY "Admins can delete audits" ON public.equipment_audits FOR DELETE TO authenticated USING (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'manager'));
CREATE INDEX idx_equipment_audits_location ON public.equipment_audits(location_id);
CREATE TRIGGER trg_equipment_audits_actor BEFORE INSERT OR UPDATE ON public.equipment_audits FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

CREATE TABLE public.equipment_audit_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_id uuid NOT NULL REFERENCES public.equipment_audits(id) ON DELETE CASCADE,
  shot_code text NOT NULL,
  photo_path text,
  location_photo_id uuid REFERENCES public.location_photos(id) ON DELETE SET NULL,
  extraction_status text NOT NULL DEFAULT 'pending',
  extraction_raw jsonb,
  taken_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT equipment_audit_photos_status_chk CHECK (extraction_status IN ('pending','processing','done','failed','skipped'))
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment_audit_photos TO authenticated;
GRANT ALL ON public.equipment_audit_photos TO service_role;
ALTER TABLE public.equipment_audit_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff manage audit photos" ON public.equipment_audit_photos FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.equipment_audits a WHERE a.id = audit_id AND public.can_access_location(a.location_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.equipment_audits a WHERE a.id = audit_id AND public.can_access_location(a.location_id)));
CREATE INDEX idx_equipment_audit_photos_audit ON public.equipment_audit_photos(audit_id);
CREATE TRIGGER trg_equipment_audit_photos_actor BEFORE INSERT OR UPDATE ON public.equipment_audit_photos FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

CREATE TABLE public.equipment_audit_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_id uuid NOT NULL REFERENCES public.equipment_audits(id) ON DELETE CASCADE,
  component text NOT NULL,
  field_key text NOT NULL,
  value text,
  corrected_value text,
  confidence text NOT NULL DEFAULT 'low',
  score numeric NOT NULL DEFAULT 0,
  source_photo_id uuid REFERENCES public.equipment_audit_photos(id) ON DELETE SET NULL,
  confirmed boolean NOT NULL DEFAULT false,
  confirmed_at timestamptz,
  confirmed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT equipment_audit_fields_conf_chk CHECK (confidence IN ('high','medium','low')),
  CONSTRAINT equipment_audit_fields_unique UNIQUE (audit_id, component, field_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment_audit_fields TO authenticated;
GRANT ALL ON public.equipment_audit_fields TO service_role;
ALTER TABLE public.equipment_audit_fields ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff manage audit fields" ON public.equipment_audit_fields FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.equipment_audits a WHERE a.id = audit_id AND public.can_access_location(a.location_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.equipment_audits a WHERE a.id = audit_id AND public.can_access_location(a.location_id)));
CREATE INDEX idx_equipment_audit_fields_audit ON public.equipment_audit_fields(audit_id);
CREATE TRIGGER trg_equipment_audit_fields_actor BEFORE INSERT OR UPDATE ON public.equipment_audit_fields FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

CREATE TABLE public.equipment_serial_patterns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand text NOT NULL,
  component text,
  pattern text NOT NULL,
  year_offset integer,
  priority integer NOT NULL DEFAULT 100,
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
GRANT SELECT ON public.equipment_serial_patterns TO authenticated;
GRANT ALL ON public.equipment_serial_patterns TO service_role;
ALTER TABLE public.equipment_serial_patterns ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff can read serial patterns" ON public.equipment_serial_patterns FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins manage serial patterns" ON public.equipment_serial_patterns FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
CREATE TRIGGER trg_equipment_serial_patterns_actor BEFORE INSERT OR UPDATE ON public.equipment_serial_patterns FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();