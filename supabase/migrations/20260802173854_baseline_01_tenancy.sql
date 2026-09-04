-- ============================================================================
-- Swimdata baseline 01 — TENANCY FOUNDATION
--
-- Everything else in the schema depends on this file. It establishes:
--   * companies            the tenant
--   * auth_company_id()    how a request's tenant reaches the database
--   * has_company_role()   capability checks, read from the JWT
--   * public.tenantize()   the one function that makes a table multi-tenant
--
-- The design rule, applied without exception: a table is either tenant-scoped
-- (company_id NOT NULL, RLS forced, tenant predicate on every policy) or it is
-- explicitly global and documented as such. There is no third category.
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;

-- ---------------------------------------------------------------------------
-- companies — the tenant boundary
-- ---------------------------------------------------------------------------
create table public.companies (
  id                          uuid primary key default gen_random_uuid(),
  name                        text not null check (length(btrim(name)) > 0),
  -- Appears in portal and unsubscribe links, so it is immutable once mail has
  -- been sent. Enforced by a trigger below rather than left to convention.
  slug                        citext not null unique,
  timezone                    text not null default 'America/New_York',

  -- Lifecycle is a real column, never derived from Stripe. A billing webhook
  -- outage must not be able to lock every tenant out of their own business.
  status                      text not null default 'trialing'
                                check (status in ('trialing','active','past_due','suspended','cancelled')),
  trial_ends_at               timestamptz,

  plan                        text not null default 'route'
                                check (plan in ('route','route_pro','route_scale')),
  -- Photo module is a paid add-on on route_pro. Kept as its own flag so the
  -- line between "photos" and "AI photo QA" can move without a schema change.
  addon_photo_app             boolean not null default false,

  -- Two DIFFERENT Stripe objects. Confusing them mixes up money that belongs
  -- to a pool company with money that belongs to Swimdata.
  --   connect_account_id  : the tenant's own Stripe account (homeowners pay them)
  --   platform_customer_id: the tenant AS a customer of Swimdata
  stripe_connect_account_id   text unique,
  stripe_platform_customer_id text unique,
  connect_charges_enabled     boolean not null default false,
  connect_payouts_enabled     boolean not null default false,

  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

comment on table public.companies is
  'The tenant. Every operational table carries company_id referencing this.';
comment on column public.companies.slug is
  'Immutable after first email send — it appears in portal and unsubscribe links.';

-- ---------------------------------------------------------------------------
-- Tenant context: read from the verified JWT, never from a table.
--
-- Deliberately STABLE and NOT security definer: it reads a request-scoped GUC,
-- touches no table, and needs no elevated rights. Making it definer would be
-- pointless privilege on the most-called function in the system.
--
-- Always call it wrapped as (SELECT public.auth_company_id()) inside a policy
-- so Postgres evaluates it once as an InitPlan instead of once per row.
-- ---------------------------------------------------------------------------
-- current_setting('request.jwt.claims', true) can be NULL *or* an empty string,
-- and ''::jsonb raises 22P02 rather than returning null. Caught by the live
-- isolation test: an unauthenticated request must be DENIED, not error. Guard
-- the cast once, here, so no caller has to remember.
create or replace function public.auth_claims()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when coalesce(current_setting('request.jwt.claims', true), '') = '' then '{}'::jsonb
    else current_setting('request.jwt.claims', true)::jsonb
  end
$$;

comment on function public.auth_claims() is
  'Verified JWT claims, or an empty object. Never raises — an absent or malformed token must deny, not error.';

create or replace function public.auth_company_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(public.auth_claims() -> 'app_metadata' ->> 'company_id', '')::uuid
$$;

comment on function public.auth_company_id() is
  'Tenant id from the verified JWT app_metadata claim. NULL for service-role and unauthenticated requests.';

create or replace function public.auth_role()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(public.auth_claims() -> 'app_metadata' ->> 'role', '')
$$;

create or replace function public.has_company_role(_roles text[])
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(public.auth_role() = any(_roles), false)
$$;

comment on function public.has_company_role(text[]) is
  'Capability check read from the JWT — costs nothing and cannot recurse into RLS.';

-- Record scope: 'all' sees the whole tenant, 'assigned' sees only own records.
create or replace function public.auth_record_scope()
returns text
language sql
stable
set search_path = ''
as $$
  -- fail closed: an unstamped token is the most restricted scope, not the least
  select coalesce(nullif(public.auth_claims() -> 'app_metadata' ->> 'record_scope', ''), 'assigned')
$$;

-- ---------------------------------------------------------------------------
-- company_id stamping.
--
-- This is what lets ~380 existing supabase.from(...) call sites keep working
-- without being rewritten. Reads are filtered implicitly by RLS; writes get
-- their company_id here rather than from client code.
--
-- Stamping policy:
--   * company_id absent            -> stamp from the session. This is the common
--                                     path and what lets existing call sites work.
--   * company_id == session tenant -> pass through.
--   * company_id != session tenant -> RAISE. Silently redirecting the row (the
--                                     first implementation) hides application bugs
--                                     and masks attacks. Neither should be quiet.
--   * no session at all            -> service-role caller must supply it explicitly.
-- ---------------------------------------------------------------------------
create or replace function public.set_company_id()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.auth_company_id();
begin
  if v_company is not null then
    if new.company_id is null then
      new.company_id := v_company;
    elsif new.company_id <> v_company then
      raise exception
        'cross-tenant write rejected on %: session tenant is %, row specified %',
        tg_table_name, v_company, new.company_id
        using errcode = 'insufficient_privilege';
    end if;
  elsif new.company_id is null then
    raise exception
      'company_id is required: no tenant session present and none supplied (table %)',
      tg_table_name
      using errcode = 'null_value_not_allowed';
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------
-- tenantize() — the single place the tenant pattern is defined.
--
-- Called once per table. Applying the pattern through one function (rather than
-- hand-writing it 70 times) is what makes it auditable: there is exactly one
-- definition of "tenant-scoped" to review, and the CI policy check asserts every
-- table went through it.
-- ---------------------------------------------------------------------------
-- search_path is pinned: this function builds dynamic SQL, so a caller-controlled
-- search_path would be an injection vector.
create or replace function public.tenantize(_table text, _restrictive_fence boolean default false)
returns void
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  -- 1. the column
  execute format(
    'alter table public.%I add column if not exists company_id uuid not null
       references public.companies(id) on delete cascade', _table);

  -- 2. default + trigger, so inserts do not need rewriting app-side
  execute format(
    'alter table public.%I alter column company_id set default public.auth_company_id()', _table);
  execute format('drop trigger if exists set_company_id on public.%I', _table);
  execute format(
    'create trigger set_company_id before insert on public.%I
       for each row execute function public.set_company_id()', _table);

  -- 3. RLS on, and FORCEd so the table owner is not exempt. Without FORCE a
  --    migration or admin script run as owner reads across tenants silently.
  execute format('alter table public.%I enable row level security', _table);
  execute format('alter table public.%I force row level security', _table);

  -- 4. the tenant predicate
  execute format('drop policy if exists tenant_select on public.%I', _table);
  execute format(
    'create policy tenant_select on public.%I for select to authenticated
       using (company_id = (select public.auth_company_id()))', _table);

  execute format('drop policy if exists tenant_write on public.%I', _table);
  execute format(
    'create policy tenant_write on public.%I for all to authenticated
       using (company_id = (select public.auth_company_id()))
       with check (company_id = (select public.auth_company_id()))', _table);

  -- 5. RESTRICTIVE fence for money tables. Permissive policies OR together, so
  --    one future policy that forgets the tenant predicate opens the table
  --    tenant-wide. A restrictive policy ANDs, and cannot be widened.
  if _restrictive_fence then
    execute format('drop policy if exists tenant_fence on public.%I', _table);
    execute format(
      'create policy tenant_fence on public.%I as restrictive for all to authenticated
         using (company_id = (select public.auth_company_id()))', _table);
  end if;

  -- 6. the index every tenant predicate needs
  execute format(
    'create index if not exists %I on public.%I (company_id)',
    _table || '_company_id_idx', _table);

  -- 7. composite unique enabling composite FKs from child tables, so a child
  --    row can never reference a parent belonging to a different tenant
  begin
    execute format(
      'alter table public.%I add constraint %I unique (company_id, id)',
      _table, _table || '_tenant_uk');
  exception when duplicate_table or duplicate_object then null;  -- re-runnable
  end;
end
$$;

comment on function public.tenantize(text, boolean) is
  'Applies the complete tenant pattern to a table: column, default, trigger, forced RLS, policies, index, composite unique.';

-- ---------------------------------------------------------------------------
-- companies itself is the one table that is NOT tenantized — it IS the tenant.
-- A user may read only their own company row, and only an owner may update it.
-- ---------------------------------------------------------------------------
alter table public.companies enable row level security;
alter table public.companies force row level security;

create policy company_self_select on public.companies
  for select to authenticated
  using (id = (select public.auth_company_id()));

create policy company_self_update on public.companies
  for update to authenticated
  using (id = (select public.auth_company_id())
         and public.has_company_role(array['owner']))
  with check (id = (select public.auth_company_id()));

-- Slug immutability, enforced rather than documented.
create or replace function public.protect_company_slug()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.slug is distinct from old.slug then
    raise exception 'companies.slug is immutable: it appears in portal and unsubscribe links'
      using errcode = 'restrict_violation';
  end if;
  return new;
end
$$;

create trigger protect_company_slug
  before update on public.companies
  for each row execute function public.protect_company_slug();

-- ---------------------------------------------------------------------------
-- updated_at, once, for every table that wants it
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger touch_updated_at before update on public.companies
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Resource limits. One tenant running an unbounded report must not be
-- everyone else's outage on a shared instance.
-- ---------------------------------------------------------------------------
alter role authenticated set statement_timeout = '10s';
alter role authenticated set idle_in_transaction_session_timeout = '30s';
alter role anon set statement_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Keep internals off the API surface.
--
-- PostgREST exposes EVERY function in `public` as an RPC endpoint. A
-- SECURITY DEFINER trigger body is therefore callable at /rest/v1/rpc/... by
-- anon unless explicitly revoked. Caught by the Supabase security advisor.
-- ---------------------------------------------------------------------------
revoke all on function public.set_company_id()                  from public, anon, authenticated;
revoke all on function public.tenantize(text, boolean)          from public, anon, authenticated;
revoke all on function public.protect_company_slug()            from public, anon, authenticated;
revoke all on function public.touch_updated_at()                from public, anon, authenticated;
revoke all on function public.auth_claims()                     from anon;
