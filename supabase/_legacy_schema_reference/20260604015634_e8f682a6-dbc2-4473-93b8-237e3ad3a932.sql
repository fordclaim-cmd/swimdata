
-- 1) Restrict OAuth token columns on integrations to service_role only
REVOKE SELECT (access_token, refresh_token) ON public.integrations FROM authenticated;
REVOKE SELECT (access_token, refresh_token) ON public.integrations FROM anon;
REVOKE UPDATE (access_token, refresh_token) ON public.integrations FROM authenticated;
REVOKE UPDATE (access_token, refresh_token) ON public.integrations FROM anon;
GRANT SELECT (access_token, refresh_token), UPDATE (access_token, refresh_token) ON public.integrations TO service_role;

-- 2) Revoke anonymous EXECUTE on SECURITY DEFINER helper functions; keep authenticated where RLS needs them
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, app_role) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.has_hr_access(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.can_edit_training(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_user_partner_company(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_quiz_questions_for_learner(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.submit_quiz_attempt(uuid, jsonb) FROM anon, PUBLIC;

GRANT EXECUTE ON FUNCTION public.has_role(uuid, app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_hr_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_edit_training(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_partner_company(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_quiz_questions_for_learner(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_quiz_attempt(uuid, jsonb) TO authenticated, service_role;
