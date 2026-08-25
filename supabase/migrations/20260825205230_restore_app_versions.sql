-- ============================================================================
-- Restore public.app_versions -- the force-upgrade gate for the mobile apps.
--
-- Read by src/hooks/useAppUpdateCheck.ts (platform + enabled, .single()) and
-- managed by src/components/admin/AppVersionManager.tsx (select *, update by
-- id). With the table absent the hook's query errored, the catch swallowed it,
-- and the "update required" prompt could never fire -- i.e. there was no way to
-- block an out-of-date native client, which is the entire point of the table.
--
-- Made tenant-scoped like everything else here, so the UNIQUE key is
-- (company_id, platform) rather than the original bare (platform): each tenant
-- gets one row per platform and .single() still resolves under RLS.
--
-- NOT seeded. The never-applied 20260821113928 seeded three rows pointing at
-- 'app.swimdata.crm' and a placeholder 'idYOUR_APP_ID' -- both stale since the
-- OnePooler rename, and seeding is a per-tenant decision now. No rows means the
-- hook finds nothing and no prompt shows, which is the correct inert default.
-- ============================================================================

create table public.app_versions (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default public.auth_company_id()
                     references public.companies(id) on delete cascade,
  platform         text not null check (platform in ('ios', 'android', 'web')),
  minimum_version  text not null default '0.0.0',
  latest_version   text not null default '0.0.0',
  store_url        text,
  release_notes    text,
  is_blocking      boolean not null default false,
  enabled          boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint app_versions_tenant_uk unique (company_id, id),
  constraint app_versions_company_platform_key unique (company_id, platform)
);

create trigger set_company_id before insert on public.app_versions
  for each row execute function public.set_company_id();
create trigger touch_updated_at before update on public.app_versions
  for each row execute function public.touch_updated_at();

alter table public.app_versions enable row level security;

create policy tenant_all on public.app_versions
  for all to authenticated
  using (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));

create policy tenant_fence on public.app_versions
  as restrictive for all to authenticated
  using (company_id = (select public.auth_company_id()));

grant select, insert, update, delete on public.app_versions to authenticated, service_role;

comment on table public.app_versions is
  'Per-tenant, per-platform minimum/latest app versions driving the in-app force-upgrade prompt.';
