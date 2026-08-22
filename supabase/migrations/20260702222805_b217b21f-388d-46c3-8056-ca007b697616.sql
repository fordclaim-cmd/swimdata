DROP INDEX IF EXISTS public.uniq_active_assignment_per_location_day;
DROP INDEX IF EXISTS public.uq_route_assignments_active_location_day;

-- Allow one open-ended active assignment per (location_id, day_of_week).
-- Closed-ended assignments (end_date IS NOT NULL) can coexist, enabling
-- route splits at a boundary date.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_assignment_per_location_day
ON public.route_assignments (location_id, day_of_week)
WHERE active = true AND end_date IS NULL;

-- Keep a fast active lookup for the UI.
CREATE INDEX IF NOT EXISTS idx_route_assignments_active_location
ON public.route_assignments (location_id, day_of_week)
WHERE active = true;