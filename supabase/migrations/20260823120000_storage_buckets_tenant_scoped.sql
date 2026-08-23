-- ============================================================================
-- Storage: create the seven buckets the app has always expected, tenant-scoped.
--
-- Audit 2026-08-23 found the app reads/writes seven buckets and production had
-- NONE of them (only inspection-pdfs / inspection-photos, unrelated and empty).
-- Photo proof-of-service — a headline product claim — could not work at all.
--
-- Layout decision, taken now because every bucket is empty and it costs nothing:
--
--     <bucket>/<company_id>/<...existing path...>
--
-- The first path segment IS the tenant. Storage RLS keys on it, which makes the
-- object store obey the same fence as the database. Previously the app wrote
-- un-prefixed paths like `logos/logo-123.png` into a shared namespace — under
-- that layout any tenant could read or overwrite another tenant's branding, and
-- no policy could tell them apart. Doing this after go-live would mean moving
-- files; doing it now is free.
--
-- The matching client change is in src/lib/storage-paths.ts — every upload site
-- routes through tenantPath() so the prefix can never be forgotten.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Buckets. All private: reads go through short-lived signed URLs.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values
  ('location-photos',  'location-photos',  false, 104857600),  -- 100MB (photo + video)
  ('guide-media',      'guide-media',      false, 104857600),  -- 100MB (video guides)
  ('customer-reports', 'customer-reports', false,  26214400),  --  25MB (PDF)
  ('quote-images',     'quote-images',     false,  26214400),
  ('task-attachments', 'task-attachments', false,  26214400),
  ('training-pdfs',    'training-pdfs',    false,  26214400),
  ('company-branding', 'company-branding', false,   5242880)   --   5MB (logos)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Tenant fence on storage.objects for exactly these seven buckets.
--    (storage.foldername(name))[1] is the first path segment == company_id.
--    auth_company_id() is STABLE and already executable by `authenticated`;
--    wrapping it in a scalar subquery makes it an InitPlan evaluated once.
--    The pre-existing inspection-* policies are untouched.
-- ---------------------------------------------------------------------------
create or replace function public.storage_tenant_buckets()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array[
    'location-photos','guide-media','customer-reports',
    'quote-images','task-attachments','training-pdfs','company-branding'
  ]
$$;

grant execute on function public.storage_tenant_buckets() to authenticated, service_role;

drop policy if exists "tenant objects read"   on storage.objects;
drop policy if exists "tenant objects insert" on storage.objects;
drop policy if exists "tenant objects update" on storage.objects;
drop policy if exists "tenant objects delete" on storage.objects;

create policy "tenant objects read"
on storage.objects for select to authenticated
using (
  bucket_id = any (public.storage_tenant_buckets())
  and (storage.foldername(name))[1] = (select public.auth_company_id())::text
);

create policy "tenant objects insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = any (public.storage_tenant_buckets())
  and (storage.foldername(name))[1] = (select public.auth_company_id())::text
);

create policy "tenant objects update"
on storage.objects for update to authenticated
using (
  bucket_id = any (public.storage_tenant_buckets())
  and (storage.foldername(name))[1] = (select public.auth_company_id())::text
)
with check (
  bucket_id = any (public.storage_tenant_buckets())
  and (storage.foldername(name))[1] = (select public.auth_company_id())::text
);

create policy "tenant objects delete"
on storage.objects for delete to authenticated
using (
  bucket_id = any (public.storage_tenant_buckets())
  and (storage.foldername(name))[1] = (select public.auth_company_id())::text
);

comment on function public.storage_tenant_buckets() is
  'The buckets whose first path segment is a company_id and which the storage tenant fence applies to.';
