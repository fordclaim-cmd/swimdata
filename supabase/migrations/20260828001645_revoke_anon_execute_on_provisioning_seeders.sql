-- Close anon/authenticated EXECUTE on the two provisioning seeders.
--
-- 20260827233712 already tried to lock these down:
--
--     revoke all on function public.seed_company_required_settings(uuid, text) from public;
--     grant  execute on function public.seed_company_required_settings(uuid, text) to service_role;
--
-- That is not enough, and the gap is easy to miss because the SQL reads as if
-- it were. `revoke ... from public` removes only the PUBLIC pseudo-role's
-- privilege. Supabase's default privileges additionally grant EXECUTE on new
-- functions in the `public` schema DIRECTLY to the `anon` and `authenticated`
-- roles, and a direct grant is not touched by revoking from PUBLIC. The
-- database linter caught it: both functions were still reported as callable by
-- `anon`, and has_function_privilege('anon', ...) confirmed it.
--
-- Why it matters: both are SECURITY DEFINER, both take a caller-supplied
-- _company_id, and neither performs an authorization check of its own. Every
-- function in `public` is exposed by PostgREST as an RPC endpoint, so
-- /rest/v1/rpc/seed_company_required_settings was reachable unauthenticated
-- against ANY tenant id. `on conflict do nothing` prevents overwriting a tenant
-- that already has settings, so this is not a takeover of an established
-- tenant -- but a tenant with no company_settings row yet could have its
-- company_name chosen by a stranger, and that name is what prints on its
-- invoices, its quotes, and its outbound email.
--
-- Nothing calls either function over RPC. Their only callers are
-- handle_new_user() and create_company(), which are SECURITY DEFINER themselves
-- and so execute as the definer rather than relying on the caller's grant.
--
-- Applied to production 2026-08-28; this file records it for a fresh database.

revoke execute on function public.seed_company_required_settings(uuid, text) from anon, authenticated;
revoke execute on function public.seed_company_starter_data(uuid) from anon, authenticated;

comment on function public.seed_company_required_settings(uuid, text) is
  'Provisioning helper. SECURITY DEFINER with no internal authz check -- callers are trusted definer functions only. EXECUTE is deliberately revoked from anon and authenticated; do not re-grant.';

comment on function public.seed_company_starter_data(uuid) is
  'Provisioning helper. SECURITY DEFINER with no internal authz check -- callers are trusted definer functions only. EXECUTE is deliberately revoked from anon and authenticated; do not re-grant.';
