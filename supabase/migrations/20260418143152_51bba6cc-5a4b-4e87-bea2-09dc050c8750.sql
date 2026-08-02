
-- Make all FKs to auth.users either SET NULL or CASCADE so admin.deleteUser succeeds.

-- SET NULL (preserve historical records)
ALTER TABLE public.visits DROP CONSTRAINT IF EXISTS visits_agent_id_fkey;
ALTER TABLE public.visits ADD CONSTRAINT visits_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.locations DROP CONSTRAINT IF EXISTS locations_assigned_agent_id_fkey;
ALTER TABLE public.locations ADD CONSTRAINT locations_assigned_agent_id_fkey FOREIGN KEY (assigned_agent_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.chemical_readings DROP CONSTRAINT IF EXISTS chemical_readings_recorded_by_fkey;
ALTER TABLE public.chemical_readings ADD CONSTRAINT chemical_readings_recorded_by_fkey FOREIGN KEY (recorded_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.location_photos DROP CONSTRAINT IF EXISTS location_photos_uploaded_by_fkey;
ALTER TABLE public.location_photos ADD CONSTRAINT location_photos_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.checklist_templates DROP CONSTRAINT IF EXISTS checklist_templates_created_by_fkey;
ALTER TABLE public.checklist_templates ADD CONSTRAINT checklist_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.expenses DROP CONSTRAINT IF EXISTS expenses_entered_by_fkey;
ALTER TABLE public.expenses ADD CONSTRAINT expenses_entered_by_fkey FOREIGN KEY (entered_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- CASCADE (delete user-specific data)
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_user_id_fkey;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_user_id_fkey;
ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
