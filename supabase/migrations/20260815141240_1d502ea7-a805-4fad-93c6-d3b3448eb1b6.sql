ALTER TABLE public.equipment
  ADD COLUMN IF NOT EXISTS equipment_type text,
  ADD COLUMN IF NOT EXISTS horsepower text,
  ADD COLUMN IF NOT EXISTS voltage text,
  ADD COLUMN IF NOT EXISTS amperage text,
  ADD COLUMN IF NOT EXISTS speed_type text,
  ADD COLUMN IF NOT EXISTS size text,
  ADD COLUMN IF NOT EXISTS year text,
  ADD COLUMN IF NOT EXISTS specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS source_photo_id uuid,
  ADD COLUMN IF NOT EXISTS ai_detected boolean NOT NULL DEFAULT false;

ALTER TABLE public.location_photos
  ADD COLUMN IF NOT EXISTS equipment_scanned_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_equipment_source_photo ON public.equipment(source_photo_id);