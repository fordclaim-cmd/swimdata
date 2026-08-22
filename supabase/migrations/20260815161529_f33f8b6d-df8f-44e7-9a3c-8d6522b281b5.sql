CREATE OR REPLACE FUNCTION public.pool_profile_volume_gal(
  _shape text, _length numeric, _width numeric, _shallow numeric, _deep numeric
) RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  avg_depth numeric;
  factor numeric;
  raw numeric;
BEGIN
  IF _shape IS NULL OR _length IS NULL OR _width IS NULL OR _shallow IS NULL OR _deep IS NULL THEN
    RETURN NULL;
  END IF;
  avg_depth := (_shallow + _deep) / 2.0;
  factor := CASE
    WHEN _shape IN ('rectangle','clipped_corner','l_shape') THEN 7.5
    ELSE 6.7
  END;
  raw := _length * _width * avg_depth * factor;
  IF raw <= 0 THEN RETURN NULL; END IF;
  RETURN (floor(raw / 100.0) * 100)::integer;
END;
$$;

CREATE OR REPLACE FUNCTION public.spa_volume_gal(
  _present boolean, _length numeric, _width numeric, _depth numeric
) RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE raw numeric;
BEGIN
  IF _present IS NOT TRUE OR _length IS NULL OR _width IS NULL OR _depth IS NULL THEN
    RETURN NULL;
  END IF;
  raw := _length * _width * _depth * 7.5;
  IF raw <= 0 THEN RETURN NULL; END IF;
  RETURN (floor(raw / 50.0) * 50)::integer;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_pool_profile_volumes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.computed_volume_gal := public.pool_profile_volume_gal(
    NEW.shape, NEW.length_ft, NEW.width_ft, NEW.shallow_depth_ft, NEW.deep_depth_ft);
  NEW.spa_volume_gal := public.spa_volume_gal(
    NEW.spa_present, NEW.spa_length_ft, NEW.spa_width_ft, NEW.spa_depth_ft);
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pool_profile_volumes ON public.pool_profiles;
CREATE TRIGGER trg_pool_profile_volumes
BEFORE INSERT OR UPDATE ON public.pool_profiles
FOR EACH ROW EXECUTE FUNCTION public.tg_pool_profile_volumes();