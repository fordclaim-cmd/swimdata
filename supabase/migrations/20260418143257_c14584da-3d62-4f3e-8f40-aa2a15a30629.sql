
ALTER TABLE public.visits ALTER COLUMN agent_id DROP NOT NULL;
DELETE FROM auth.users WHERE id='12fab81a-bfea-45fc-a352-215344359587';
