-- Backfill created_by from the earliest 'create' activity entry that has an actor
UPDATE public.visits v
SET created_by = a.user_id
FROM (
  SELECT DISTINCT ON (entity_id) entity_id, user_id
  FROM public.activity_log
  WHERE entity_type = 'visit' AND action = 'create' AND user_id IS NOT NULL
  ORDER BY entity_id, created_at ASC
) a
WHERE a.entity_id = v.id AND v.created_by IS NULL;

-- Backfill updated_by from the most recent activity entry with an actor
UPDATE public.visits v
SET updated_by = a.user_id
FROM (
  SELECT DISTINCT ON (entity_id) entity_id, user_id, created_at
  FROM public.activity_log
  WHERE entity_type = 'visit' AND user_id IS NOT NULL
  ORDER BY entity_id, created_at DESC
) a
WHERE a.entity_id = v.id AND v.updated_by IS NULL;

-- If a stop was never touched after creation, the creator is also the last modifier
UPDATE public.visits
SET updated_by = created_by
WHERE updated_by IS NULL AND created_by IS NOT NULL;
