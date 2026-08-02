-- 1. Add columns
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS first_name text,
  ADD COLUMN IF NOT EXISTS last_name  text;

-- 2. Clean leading numbers from `name` (handle uniqueness collisions with a #N suffix)
WITH cleaned AS (
  SELECT
    id,
    name AS old_name,
    customer_type,
    CASE
      WHEN name ~ '^[0-9]' THEN regexp_replace(trim(regexp_replace(name, '^[0-9]+\s+', '')), '\s+', ' ', 'g')
      ELSE regexp_replace(trim(name), '\s+', ' ', 'g')
    END AS cleaned_name
  FROM public.customers
),
ranked AS (
  SELECT
    id, old_name, customer_type, cleaned_name,
    ROW_NUMBER() OVER (
      PARTITION BY lower(trim(cleaned_name))
      ORDER BY (old_name = cleaned_name) DESC, id
    ) AS rn
  FROM cleaned
)
UPDATE public.customers c
SET name = CASE WHEN r.rn = 1 THEN r.cleaned_name ELSE r.cleaned_name || ' #' || r.rn END
FROM ranked r
WHERE c.id = r.id
  AND c.name <> CASE WHEN r.rn = 1 THEN r.cleaned_name ELSE r.cleaned_name || ' #' || r.rn END;

-- 3. Backfill first_name / last_name for residential customers
UPDATE public.customers
SET
  first_name = NULLIF(split_part(name, ' ', 1), ''),
  last_name  = CASE
                 WHEN array_length(string_to_array(name, ' '), 1) > 1
                   THEN (string_to_array(name, ' '))[array_length(string_to_array(name, ' '), 1)]
                 ELSE NULL
               END
WHERE COALESCE(customer_type, 'residential') = 'residential'
  AND name IS NOT NULL AND name <> '';

-- 4. For commercial customers, ensure business_name is populated
UPDATE public.customers
SET business_name = name
WHERE customer_type = 'commercial'
  AND (business_name IS NULL OR business_name = '')
  AND name IS NOT NULL AND name <> '';

-- 5. Trigger: keep `name` derived from first/last (residential) or business_name (commercial)
CREATE OR REPLACE FUNCTION public.sync_customer_display_name()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_derived text;
BEGIN
  IF COALESCE(NEW.customer_type, 'residential') = 'commercial' THEN
    v_derived := NULLIF(trim(COALESCE(NEW.business_name, '')), '');
  ELSE
    v_derived := NULLIF(trim(regexp_replace(
      COALESCE(NEW.first_name, '') || ' ' || COALESCE(NEW.last_name, ''),
      '\s+', ' ', 'g'
    )), '');
  END IF;

  IF v_derived IS NOT NULL THEN
    NEW.name := v_derived;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_customer_display_name ON public.customers;
CREATE TRIGGER trg_sync_customer_display_name
BEFORE INSERT OR UPDATE OF first_name, last_name, business_name, customer_type, name
ON public.customers
FOR EACH ROW
EXECUTE FUNCTION public.sync_customer_display_name();