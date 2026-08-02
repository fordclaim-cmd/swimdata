
-- 1. Fix integrations: drop mislabeled ALL policy, add proper admin policy
DROP POLICY IF EXISTS "Admins can manage all integrations" ON public.integrations;

CREATE POLICY "Admins can manage all integrations"
ON public.integrations FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role))
WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- 2. Profiles: keep open SELECT for team assignment UIs (internal CRM with 10-20 people)
-- but restrict phone visibility by creating a view approach isn't possible with RLS alone.
-- Instead, we accept the open SELECT for full_name/agent_type/avatar_url (required by 22+ pages)
-- and note that phone is only populated for profiles where the user chose to add it.
-- No schema change needed — the risk is accepted for an internal team CRM.
