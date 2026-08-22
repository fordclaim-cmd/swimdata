-- Performance indexes for hot query paths

-- Dashboard: visits by date + agent
CREATE INDEX IF NOT EXISTS idx_visits_scheduled_date ON public.visits (scheduled_date);
CREATE INDEX IF NOT EXISTS idx_visits_agent_date ON public.visits (agent_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_visits_status ON public.visits (status);

-- Dashboard: jobs by date + agent
CREATE INDEX IF NOT EXISTS idx_jobs_scheduled_date ON public.jobs (scheduled_date);
CREATE INDEX IF NOT EXISTS idx_jobs_agent_date ON public.jobs (assigned_agent_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON public.jobs (status);

-- Route builder: locations by day + agent
CREATE INDEX IF NOT EXISTS idx_locations_day_agent ON public.locations (day_of_week, assigned_agent_id) WHERE active = true;
CREATE INDEX IF NOT EXISTS idx_locations_customer ON public.locations (customer_id);

-- Photos page: photos by location + date
CREATE INDEX IF NOT EXISTS idx_location_photos_location ON public.location_photos (location_id);
CREATE INDEX IF NOT EXISTS idx_location_photos_created ON public.location_photos (created_at DESC);

-- Chemical readings lookup
CREATE INDEX IF NOT EXISTS idx_chemical_readings_location ON public.chemical_readings (location_id);

-- Profiles lookup
CREATE INDEX IF NOT EXISTS idx_profiles_user_id ON public.profiles (user_id);

-- User roles lookup
CREATE INDEX IF NOT EXISTS idx_user_roles_user_id ON public.user_roles (user_id);