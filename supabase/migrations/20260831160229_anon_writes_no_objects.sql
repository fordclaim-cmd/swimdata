-- ============================================================================
-- Correction to the migration immediately before this one.
--
-- That migration ended with:
--
--     revoke insert, update, delete on storage.objects from anon;
--
-- It reported success and removed nothing. storage.objects is owned by
-- supabase_storage_admin and its grants were made BY supabase_storage_admin:
--
--     anon=arwdDxtm/supabase_storage_admin
--
-- A REVOKE only removes grants made by the role running it. Postgres holds the
-- privileges WITH GRANT OPTION but is not the grantor, so the statement was a
-- silent no-op -- no error, no warning, and has_table_privilege('anon',
-- 'storage.objects','INSERT') was still true afterwards. `set local role
-- supabase_storage_admin` to revoke as the grantor is refused on this project
-- ("permission denied to set role"), so that grant is platform-managed and
-- cannot be removed from a migration at all. This is the same family as the
-- "revoke from public does not remove Supabase's direct grants" trap, one
-- level further in: revoking BY NAME is also not enough when you are not the
-- grantor. Verify the privilege afterwards; never trust the absence of an
-- error.
--
-- The hole itself is already closed: RLS is enabled on storage.objects and the
-- previous migration dropped the last two anon policies, so anon writes are
-- denied for want of any permissive policy. What was lost was the belt to that
-- braces -- the guarantee that a future stray permissive policy cannot
-- resurrect anonymous upload on its own.
--
-- This restores that guarantee inside RLS, which we do control. Three
-- RESTRICTIVE policies, one per write command (a policy takes exactly one
-- command, so ALL would also cover SELECT and that is deliberately avoided:
-- anon reads are already dead for want of a permissive policy, and a
-- restrictive deny on SELECT would silently break a genuinely public bucket if
-- one is ever added). RESTRICTIVE policies AND with everything else, so no
-- later permissive policy can override them. They apply to anon only;
-- authenticated is untouched and service_role bypasses RLS entirely, so the
-- edge functions that write objects with a service client are unaffected.
--
-- No caller is lost: every upload site in src/ runs on an authenticated page,
-- and every edge function that writes storage uses a service-role client. The
-- unauthenticated client portal reads through signed URLs minted server-side.
-- ============================================================================

drop policy if exists "anon writes no objects insert" on storage.objects;
drop policy if exists "anon writes no objects update" on storage.objects;
drop policy if exists "anon writes no objects delete" on storage.objects;

create policy "anon writes no objects insert"
on storage.objects as restrictive for insert to anon
with check (false);

create policy "anon writes no objects update"
on storage.objects as restrictive for update to anon
using (false)
with check (false);

create policy "anon writes no objects delete"
on storage.objects as restrictive for delete to anon
using (false);
