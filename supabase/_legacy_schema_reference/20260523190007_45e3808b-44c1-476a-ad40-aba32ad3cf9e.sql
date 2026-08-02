GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.has_hr_access(uuid) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.can_edit_training(uuid) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.get_user_partner_company(uuid) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.norm_phone(text) TO authenticated, anon;