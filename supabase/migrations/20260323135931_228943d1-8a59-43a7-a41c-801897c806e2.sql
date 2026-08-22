
-- Remove duplicate visits: keep the earliest-created row per (agent_id, location_id, scheduled_date)
DELETE FROM visits
WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY agent_id, location_id, scheduled_date
      ORDER BY created_at ASC
    ) as rn
    FROM visits
  ) sub
  WHERE rn > 1
);

-- Add unique constraint to prevent future duplicates
CREATE UNIQUE INDEX visits_agent_location_date_unique
  ON visits (agent_id, location_id, scheduled_date);
