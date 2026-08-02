-- ============================================================================
-- Swimdata baseline 02 — IDENTITY, ROLES, GRANTS
--
-- Three layers, never one flat key list:
--   role         = capability   (what you can do)
--   record_scope = visibility   (whose records you see)
--   grants       = additive exceptions, each backed by a real policy
-- ============================================================================

create type public.company_role as enum ('owner','dispatcher','office','tech','read_only');
create type public.record_scope as enum ('all','assigned');
create type public.grant_key as enum (
  'see_pricing','collect_payment','job_costing','manage_users',
  'manage_billing','edit_routes','view_reports','delete_records'
);

create table public.profiles (
  id                    uuid primary key references auth.users(id) on delete cascade,
  company_id            uuid not null references public.companies(id) on delete cascade,
  full_name             text not null default '',
  email                 citext,
  phone                 text,
  username              citext,
  avatar_path           text,
  role                  public.company_role not null default 'tech',
  record_scope          public.record_scope not null default 'assigned',
  -- Field-worker label (technician, repair tech...). Drives UI copy only.
  -- Deliberately NOT a role: it must never affect authorization.
  agent_type            text,
  active                boolean not null default true,
  must_change_password  boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- Scoped to the tenant, never globally unique: a global index means tenant A
-- registering 'jsmith' permanently blocks tenant B from ever having one.
create unique index profiles_company_username_uk on public.profiles (company_id, username) where username is not null;
create unique index profiles_company_email_uk    on public.profiles (company_id, email)    where email is not null;
create index profiles_company_role_idx on public.profiles (company_id, role) where active;

alter table public.profiles enable row level security;
alter table public.profiles force row level security;
alter table public.profiles alter column company_id set default public.auth_company_id();
create trigger set_company_id before insert on public.profiles
  for each row execute function public.set_company_id();
create trigger touch_updated_at before update on public.profiles
  for each row execute function public.touch_updated_at();
alter table public.profiles add constraint profiles_tenant_uk unique (company_id, id);
create index profiles_company_id_idx on public.profiles (company_id);

-- A user must always be able to read their OWN row (app bootstrap), so these
-- are hand-written rather than generated. The RESTRICTIVE fence below still
-- ANDs the tenant boundary onto every one of them.
create policy profile_self_select on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profile_tenant_select on public.profiles for select to authenticated
  using (company_id = (select public.auth_company_id()));
create policy profile_self_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy profile_admin_write on public.profiles for all to authenticated
  using (company_id = (select public.auth_company_id())
         and public.has_company_role(array['owner','dispatcher']))
  with check (company_id = (select public.auth_company_id())
         and public.has_company_role(array['owner','dispatcher']));
create policy tenant_fence on public.profiles as restrictive for all to authenticated
  using (company_id = (select public.auth_company_id()));

-- Nobody promotes themselves, and nobody moves between companies.
create or replace function public.guard_role_escalation()
returns trigger language plpgsql security definer set search_path = '' as $fn$
begin
  if (new.role is distinct from old.role or new.record_scope is distinct from old.record_scope)
     and not public.has_company_role(array['owner'])
     and public.auth_company_id() is not null then
    raise exception 'only an owner may change role or record_scope'
      using errcode = 'insufficient_privilege';
  end if;
  if new.company_id is distinct from old.company_id then
    raise exception 'a user cannot be moved between companies'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $fn$;

create trigger guard_role_escalation before update on public.profiles
  for each row execute function public.guard_role_escalation();
revoke all on function public.guard_role_escalation() from public, anon, authenticated;

-- Eight grants, closed set, fails closed.
create table public.user_grants (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  profile_id uuid not null,
  grant_key  public.grant_key not null,
  granted_at timestamptz not null default now(),
  granted_by uuid references public.profiles(id) on delete set null,
  unique (profile_id, grant_key),
  foreign key (company_id, profile_id) references public.profiles(company_id, id) on delete cascade
);
select public.tenantize('user_grants');

create or replace function public.has_grant(_key public.grant_key)
returns boolean language sql stable security definer set search_path = '' as $fn$
  select exists (
    select 1 from public.user_grants g
     where g.profile_id = (select auth.uid())
       and g.company_id = (select public.auth_company_id())
       and g.grant_key  = _key
  ) or public.has_company_role(array['owner'])
$fn$;
revoke all on function public.has_grant(public.grant_key) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Custom Access Token Hook. Stamps tenant/role/scope into app_metadata so every
-- policy reads them for free. MUST be app_metadata — users can edit user_metadata.
--
-- ENABLE AT: Dashboard > Authentication > Hooks > Custom Access Token
-- Until it is enabled, tokens carry no company_id and every policy denies.
-- ---------------------------------------------------------------------------
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
declare p record; claims jsonb;
begin
  select company_id, role, record_scope, active into p
    from public.profiles where id = (event ->> 'user_id')::uuid;
  claims := coalesce(event -> 'claims', '{}'::jsonb);
  if p.company_id is null or not p.active then
    -- No profile or deactivated: mint a token with NO tenant. Every policy then
    -- evaluates false and the user sees nothing, rather than erroring.
    claims := jsonb_set(claims, '{app_metadata}',
      coalesce(claims -> 'app_metadata', '{}'::jsonb) || jsonb_build_object('company_id', null));
  else
    claims := jsonb_set(claims, '{app_metadata}',
      coalesce(claims -> 'app_metadata', '{}'::jsonb) || jsonb_build_object(
        'company_id', p.company_id, 'role', p.role, 'record_scope', p.record_scope));
  end if;
  return jsonb_set(event, '{claims}', claims);
end $fn$;

grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook(jsonb) from public, anon, authenticated;
grant select on public.profiles to supabase_auth_admin;
create policy auth_admin_read_profiles on public.profiles as permissive
  for select to supabase_auth_admin using (true);
