-- Backstop: if the bytes land in storage but the client never writes the
-- location_photos row (app killed, device offline forever), create a minimal
-- row so the photo is never invisible.
CREATE OR REPLACE FUNCTION public.backfill_location_photo_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_folder text;
  v_file   text;
  v_id     uuid;
  v_loc    uuid;
BEGIN
  IF NEW.bucket_id <> 'location-photos' THEN
    RETURN NEW;
  END IF;

  v_folder := split_part(NEW.name, '/', 1);
  v_file   := split_part(NEW.name, '/', 2);

  -- Only rows written by the UUID-per-photo uploader can be reconciled.
  BEGIN
    v_id := (regexp_replace(v_file, '\.[^.]+$', ''))::uuid;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;

  -- First path segment is either a location id or the uploader's user id.
  BEGIN
    v_loc := v_folder::uuid;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;

  IF NOT EXISTS (SELECT 1 FROM public.locations WHERE id = v_loc) THEN
    v_loc := NULL;
  END IF;

  INSERT INTO public.location_photos (id, location_id, photo_url, uploaded_by, media_type, taken_at)
  VALUES (
    v_id,
    v_loc,
    'location-photos/' || NEW.name,
    NEW.owner,
    CASE WHEN NEW.name ILIKE '%.mp4' OR NEW.name ILIKE '%.mov' THEN 'video' ELSE 'photo' END,
    COALESCE(NEW.created_at, now())
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS backfill_location_photo_row ON storage.objects;
CREATE TRIGGER backfill_location_photo_row
AFTER INSERT ON storage.objects
FOR EACH ROW
EXECUTE FUNCTION public.backfill_location_photo_row();