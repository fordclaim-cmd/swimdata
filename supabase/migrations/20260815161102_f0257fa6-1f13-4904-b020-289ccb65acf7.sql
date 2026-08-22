-- Equipment supersede semantics for the Equipment Audit module
ALTER TABLE public.equipment
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS superseded_at timestamptz,
  ADD COLUMN IF NOT EXISTS superseded_by_audit_id uuid REFERENCES public.equipment_audits(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_verified_audit_id uuid REFERENCES public.equipment_audits(id) ON DELETE SET NULL;

ALTER TABLE public.equipment DROP CONSTRAINT IF EXISTS equipment_status_chk;
ALTER TABLE public.equipment ADD CONSTRAINT equipment_status_chk CHECK (status IN ('active','superseded','removed'));

CREATE INDEX IF NOT EXISTS idx_equipment_location_status ON public.equipment(location_id, status);

CREATE TABLE public.equipment_field_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_item_id uuid NOT NULL REFERENCES public.equipment(id) ON DELETE CASCADE,
  field_name text NOT NULL,
  old_value text,
  new_value text,
  audit_id uuid REFERENCES public.equipment_audits(id) ON DELETE SET NULL,
  source_photo_id uuid REFERENCES public.equipment_audit_photos(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
GRANT SELECT, INSERT ON public.equipment_field_history TO authenticated;
GRANT ALL ON public.equipment_field_history TO service_role;
ALTER TABLE public.equipment_field_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff can view equipment history" ON public.equipment_field_history FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.equipment e WHERE e.id = equipment_item_id AND public.can_access_location(e.location_id)));
CREATE POLICY "Staff can add equipment history" ON public.equipment_field_history FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.equipment e WHERE e.id = equipment_item_id AND public.can_access_location(e.location_id)));
CREATE INDEX idx_equipment_field_history_item ON public.equipment_field_history(equipment_item_id);
CREATE INDEX idx_equipment_field_history_audit ON public.equipment_field_history(audit_id);
CREATE TRIGGER trg_equipment_field_history_actor BEFORE INSERT OR UPDATE ON public.equipment_field_history FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();