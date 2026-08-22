-- 1. pool_profiles ------------------------------------------------------
CREATE TABLE public.pool_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  water_body_id uuid REFERENCES public.water_bodies(id) ON DELETE SET NULL,
  shape text CHECK (shape IN ('rectangle','clipped_corner','freeform','kidney','l_shape','other')),
  length_ft numeric, width_ft numeric, shallow_depth_ft numeric, deep_depth_ft numeric,
  computed_volume_gal integer,
  spa_present boolean NOT NULL DEFAULT false,
  spa_length_ft numeric, spa_width_ft numeric, spa_depth_ft numeric, spa_volume_gal integer,
  suction_pipe_in numeric, return_pipe_in numeric,
  skimmer_count integer, main_drain_count integer, vgb_cover_legible boolean,
  enclosure text CHECK (enclosure IN ('none','screen','partial')),
  tree_cover text CHECK (tree_cover IN ('none','light','heavy')),
  sanitizer text CHECK (sanitizer IN ('salt','tab','liquid','mineral','unknown')),
  water_features integer NOT NULL DEFAULT 0,
  finish_type text, deck_type text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pool_profiles TO authenticated;
GRANT ALL ON public.pool_profiles TO service_role;
ALTER TABLE public.pool_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff view pool profiles" ON public.pool_profiles FOR SELECT TO authenticated USING (public.can_access_location(property_id));
CREATE POLICY "Staff insert pool profiles" ON public.pool_profiles FOR INSERT TO authenticated WITH CHECK (public.can_access_location(property_id));
CREATE POLICY "Staff update pool profiles" ON public.pool_profiles FOR UPDATE TO authenticated USING (public.can_access_location(property_id));
CREATE POLICY "Admins delete pool profiles" ON public.pool_profiles FOR DELETE TO authenticated USING (public.has_role(auth.uid(),'admin'));
CREATE INDEX idx_pool_profiles_property ON public.pool_profiles(property_id);
CREATE INDEX idx_pool_profiles_water_body ON public.pool_profiles(water_body_id);
CREATE TRIGGER trg_pool_profiles_actor BEFORE INSERT OR UPDATE ON public.pool_profiles FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

-- 2. equipment (the equipment_items table for this app) -------------------
ALTER TABLE public.equipment
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS product_line text,
  ADD COLUMN IF NOT EXISTS mfg_date date,
  ADD COLUMN IF NOT EXISTS mfg_date_source text,
  ADD COLUMN IF NOT EXISTS extraction_confidence numeric,
  ADD COLUMN IF NOT EXISTS confirmed_by uuid,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS audit_id uuid REFERENCES public.equipment_audits(id) ON DELETE SET NULL;
ALTER TABLE public.equipment DROP CONSTRAINT IF EXISTS equipment_category_chk;
ALTER TABLE public.equipment ADD CONSTRAINT equipment_category_chk CHECK (category IS NULL OR category IN ('pump_wet_end','pump_motor','filter','heater','heat_pump','salt_system','automation','timer','booster_pump','cleaner','light','chlorinator','valve','other'));
ALTER TABLE public.equipment DROP CONSTRAINT IF EXISTS equipment_mfg_date_source_chk;
ALTER TABLE public.equipment ADD CONSTRAINT equipment_mfg_date_source_chk CHECK (mfg_date_source IS NULL OR mfg_date_source IN ('serial_decode','customer_reported','label_floor','regulatory_ceiling','estimate'));
CREATE INDEX IF NOT EXISTS idx_equipment_category ON public.equipment(category);
CREATE INDEX IF NOT EXISTS idx_equipment_audit ON public.equipment(audit_id);

-- 3. equipment_audit_photos (the equipment_photos table) ------------------
ALTER TABLE public.equipment_audit_photos
  ADD COLUMN IF NOT EXISTS equipment_item_id uuid REFERENCES public.equipment(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS extracted_json jsonb,
  ADD COLUMN IF NOT EXISTS captured_lat numeric,
  ADD COLUMN IF NOT EXISTS captured_lng numeric;
ALTER TABLE public.equipment_audit_photos DROP CONSTRAINT IF EXISTS equipment_audit_photos_status_chk;
ALTER TABLE public.equipment_audit_photos ADD CONSTRAINT equipment_audit_photos_status_chk CHECK (extraction_status IN ('pending','processing','done','complete','failed','skipped','no_label'));
CREATE INDEX IF NOT EXISTS idx_equipment_audit_photos_item ON public.equipment_audit_photos(equipment_item_id);
CREATE INDEX IF NOT EXISTS idx_equipment_audit_photos_audit ON public.equipment_audit_photos(audit_id);
CREATE INDEX IF NOT EXISTS idx_equipment_audit_photos_location_photo ON public.equipment_audit_photos(location_photo_id);

-- 4. equipment_audits extensions -----------------------------------------
ALTER TABLE public.equipment_audits
  ADD COLUMN IF NOT EXISTS tech_id uuid,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS pool_profile_id uuid REFERENCES public.pool_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS required_gpm_8hr numeric,
  ADD COLUMN IF NOT EXISTS required_gpm_6hr numeric,
  ADD COLUMN IF NOT EXISTS pipe_ceiling_gpm numeric,
  ADD COLUMN IF NOT EXISTS filter_capacity_gpm numeric,
  ADD COLUMN IF NOT EXISTS bottleneck text;
ALTER TABLE public.equipment_audits DROP CONSTRAINT IF EXISTS equipment_audits_status_chk;
ALTER TABLE public.equipment_audits ADD CONSTRAINT equipment_audits_status_chk CHECK (status IN ('draft','in_progress','extracting','review','in_review','complete','finalized'));
CREATE INDEX IF NOT EXISTS idx_equipment_audits_property_status ON public.equipment_audits(location_id, status);
CREATE INDEX IF NOT EXISTS idx_equipment_audits_pool_profile ON public.equipment_audits(pool_profile_id);
CREATE INDEX IF NOT EXISTS idx_equipment_audits_water_body ON public.equipment_audits(water_body_id);
CREATE INDEX IF NOT EXISTS idx_equipment_audits_tech ON public.equipment_audits(tech_id);

-- 5. spec_catalog ---------------------------------------------------------
CREATE TABLE public.spec_catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand text NOT NULL,
  category text NOT NULL,
  model_pattern text NOT NULL,
  canonical_specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  expected_life_months integer,
  expected_life_months_sefl integer,
  date_decoder_regex text,
  date_decoder_map jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid
);
GRANT SELECT ON public.spec_catalog TO authenticated;
GRANT ALL ON public.spec_catalog TO service_role;
ALTER TABLE public.spec_catalog ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff read spec catalog" ON public.spec_catalog FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins manage spec catalog" ON public.spec_catalog FOR ALL TO authenticated USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
CREATE UNIQUE INDEX idx_spec_catalog_unique ON public.spec_catalog(brand, category, model_pattern);
CREATE TRIGGER trg_spec_catalog_actor BEFORE INSERT OR UPDATE ON public.spec_catalog FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();

-- 6. replacement_forecast -------------------------------------------------
CREATE TABLE public.replacement_forecast (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_item_id uuid NOT NULL REFERENCES public.equipment(id) ON DELETE CASCADE,
  audit_id uuid REFERENCES public.equipment_audits(id) ON DELETE SET NULL,
  eol_date date,
  confidence text,
  est_cost_cents integer,
  quote_status text NOT NULL DEFAULT 'none' CHECK (quote_status IN ('none','queued','quoted','sold','declined')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.replacement_forecast TO authenticated;
GRANT ALL ON public.replacement_forecast TO service_role;
ALTER TABLE public.replacement_forecast ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff view forecast" ON public.replacement_forecast FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.equipment e WHERE e.id = equipment_item_id AND public.can_access_location(e.location_id)));
CREATE POLICY "Staff insert forecast" ON public.replacement_forecast FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.equipment e WHERE e.id = equipment_item_id AND public.can_access_location(e.location_id)));
CREATE POLICY "Staff update forecast" ON public.replacement_forecast FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.equipment e WHERE e.id = equipment_item_id AND public.can_access_location(e.location_id)));
CREATE POLICY "Admins delete forecast" ON public.replacement_forecast FOR DELETE TO authenticated USING (public.has_role(auth.uid(),'admin'));
CREATE INDEX idx_replacement_forecast_item ON public.replacement_forecast(equipment_item_id);
CREATE INDEX idx_replacement_forecast_audit ON public.replacement_forecast(audit_id);
CREATE TRIGGER trg_replacement_forecast_actor BEFORE INSERT OR UPDATE ON public.replacement_forecast FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();