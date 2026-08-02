
-- 1. Fix mutable search_path on norm_phone
CREATE OR REPLACE FUNCTION public.norm_phone(p text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $function$
  SELECT CASE
    WHEN p IS NULL THEN NULL
    ELSE RIGHT(regexp_replace(p, '[^0-9]', '', 'g'), 10)
  END;
$function$;

-- 2. Lock down SECURITY DEFINER helper functions so they can't be invoked
-- by anon or generic authenticated callers via PostgREST. Keep them callable
-- from RLS policies / triggers (which run as the function owner regardless).
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, app_role) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.has_hr_access(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.can_edit_training(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_user_partner_company(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.norm_phone(text) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.handle_partner_invoice_payment() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.link_comm_to_customer() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.cleanup_expired_oauth_tokens() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.enqueue_email(text, jsonb) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.delete_email(text, bigint) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.read_email_batch(text, integer, integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.move_to_dlq(text, text, bigint, jsonb) FROM anon, authenticated, public;

-- 3. Replace hardcoded UUIDs in can_edit_training with a managed role
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'training_editor';
