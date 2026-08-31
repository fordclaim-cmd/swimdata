-- ============================================================================
-- Storage blocker 5: a cross-tenant read of inspection files, and an anonymous
-- write into the only two buckets with no size limit.
--
-- WHAT WAS WRONG
--
-- Every policy on storage.objects is PERMISSIVE (there were zero RESTRICTIVE
-- ones), so policies OR together and the loosest one wins. Three policies
-- predate the tenant fence of 20260823150759 and were left untouched by it:
--
--   'members read inspection files'  {authenticated} SELECT
--       using (bucket_id in ('inspection-photos','inspection-pdfs'))
--       -- no tenant predicate at all. ORed against 'tenant objects read',
--       -- it let ANY authenticated user of ANY company read every inspection
--       -- photo and PDF in the project. These are photographs of customers'
--       -- homes; this is the sensitive asset in the whole object store.
--
--   'anon upload inspection pdfs'    {anon} INSERT into inspection-pdfs
--   'anon upload inspection photos'  {anon} INSERT into inspection-photos
--       -- unauthenticated writes, gated only on a filename shape, into the
--       -- two buckets that carry file_size_limit = NULL. Unlimited
--       -- unauthenticated upload is a storage-bill attack. The project's
--       -- legacy anon JWT (exp ~2036) is still enabled and is public by
--       -- design, so "anon" here means "anybody on the internet".
--
-- IS THE ANON INTAKE LIVE? NO. The evidence, all of it checked:
--   * no route in src/App.tsx, and no file under src/ references
--     'inspection-photos', 'inspection-pdfs', the inspections table, or the
--     inspection_items table (the only 'inspection' hits in src/ are the
--     work-order type labels in src/lib/request-types.ts, e.g.
--     "New Client Pool Inspection", which are unrelated strings);
--   * no edge function touches either bucket or either table;
--   * public.inspections and public.inspection_items each hold 0 rows;
--   * both buckets hold 0 objects (the other seven hold 18 between them);
--   * the anon policies hardcode company_id a76a9451-…-ce38216ce80b, the
--     'Swimdata Demo Co' seed tenant, so they could only ever have written
--     into the demo company no matter who called them;
--   * the filename convention is 'FBP-########-XXXX', carried over from the
--     prior company's app.
-- This is scaffolding that was copied in, never wired up, and never used. It
-- is removed rather than fenced: there is no caller to keep working.
--
-- WHAT THIS DOES
--   1. Folds the two inspection buckets into storage_tenant_buckets(), so the
--      existing four tenant policies cover them and the special-case read
--      policy can go. One fence, nine buckets, no second idiom to keep in
--      sync. Free to do now precisely because both buckets are empty: the
--      layout <bucket>/<company_id>/<rest> applies from the first object on.
--   2. Drops all three legacy inspection policies.
--   3. Drops the matching anon INSERT policies on public.inspections and
--      public.inspection_items, and revokes the INSERT grant that
--      20260827120000 deliberately left in place for them -- by name from
--      anon, because revoking from public does not remove Supabase's direct
--      grant. authenticated keeps INSERT: tenant_all + the role fence are the
--      real callers and they are untouched.
--   4. Revokes INSERT/UPDATE/DELETE on storage.objects from anon by name.
--      Nothing anonymous writes objects anywhere in this app -- every upload
--      site in src/ runs on an authenticated page, and every edge function
--      that writes storage uses a service-role client -- so this costs no
--      caller and means a future stray permissive policy cannot resurrect the
--      hole on its own. anon SELECT is left alone: it is already dead under
--      RLS (no anon policy remains on storage.objects) and revoking read is
--      the change that silently breaks a public page nobody remembered.
--   5. Puts a file_size_limit on both buckets regardless, matching the 25MB
--      the other document/image buckets use.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The tenant bucket list grows by two.
-- ---------------------------------------------------------------------------
create or replace function public.storage_tenant_buckets()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array[
    'location-photos','guide-media','customer-reports',
    'quote-images','task-attachments','training-pdfs','company-branding',
    'inspection-photos','inspection-pdfs'
  ]
$$;

-- ---------------------------------------------------------------------------
-- 2. The three legacy policies go. The tenant policies now cover these
--    buckets: read/insert/update/delete for authenticated, first path segment
--    must equal the caller's company_id.
-- ---------------------------------------------------------------------------
drop policy if exists "members read inspection files"  on storage.objects;
drop policy if exists "anon upload inspection pdfs"    on storage.objects;
drop policy if exists "anon upload inspection photos"  on storage.objects;

-- ---------------------------------------------------------------------------
-- 3. The table-level half of the same dead intake.
-- ---------------------------------------------------------------------------
drop policy if exists "anon can file an inspection"    on public.inspections;
drop policy if exists "anon can file inspection items" on public.inspection_items;

revoke insert on public.inspections      from anon;
revoke insert on public.inspection_items from anon;

-- ---------------------------------------------------------------------------
-- 4. Anonymous callers write no objects, in any bucket.
-- ---------------------------------------------------------------------------
revoke insert, update, delete on storage.objects from anon;

-- ---------------------------------------------------------------------------
-- 5. No bucket is unlimited.
-- ---------------------------------------------------------------------------
update storage.buckets
   set file_size_limit = 26214400          -- 25MB, as customer-reports et al
 where id in ('inspection-photos', 'inspection-pdfs')
   and file_size_limit is distinct from 26214400;

comment on function public.storage_tenant_buckets() is
  'The buckets whose first path segment is a company_id and which the storage tenant fence applies to. Mirrored in src/lib/storage-paths.ts.';
