INSERT INTO public.profiles (user_id, full_name, agent_type)
VALUES ('6a336c82-3867-4452-97c0-f20af29dbaa2', 'Justin Ford', 'technician')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.user_roles (user_id, role)
VALUES ('6a336c82-3867-4452-97c0-f20af29dbaa2', 'agent')
ON CONFLICT (user_id, role) DO NOTHING;