-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823181926 as "port_rpcs_01_foundation".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- ============================================================================
-- Port of the legacy stored-procedure layer, part 1/6 — prerequisites + identity.
--
-- The Aug-2 rebuild recreated tables, views and RLS from authored baselines but
-- never replayed the 157 legacy migrations, which is where every stored
-- procedure lived. 26 of the 27 RPCs the app calls are therefore absent. The
-- definitions are recovered from the repo's own migration files and adapted --
-- they cannot be replayed verbatim for two reasons:
--
--   1. The role model changed. `has_role(uuid, app_role)` and the `app_role`
--      enum are gone; the tenant model is company_role + has_company_role().
--   2. They are SECURITY DEFINER and carry NO company_id predicate. SECURITY
--      DEFINER bypasses RLS, so replaying them as-is would let a dispatcher at
--      one company mutate another company's routes -- the same cross-tenant
--      hole just closed in the edge functions, but at the database layer where
--      the tenant fence cannot catch it. Every ported function is scoped.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- pgmq: the email pipeline (enqueue_email / read_email_batch / delete_email /
-- move_to_dlq) is a thin wrapper over it and cannot work without it.
-- ---------------------------------------------------------------------------
create extension if not exists pgmq;

-- ---------------------------------------------------------------------------
-- route_edit_locks: stops two dispatchers editing the same tech-day at once.
-- ---------------------------------------------------------------------------
create table if not exists public.route_edit_locks (
  id           uuid primary key default gen_random_uuid(),
  agent_id     uuid not null references public.profiles(id) on delete cascade,
  day_of_week  smallint not null check (day_of_week between 0 and 6),
  locked_by    uuid references public.profiles(id) on delete set null,
  locked_at    timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='route_edit_locks_agent_day_key') then
    alter table public.route_edit_locks
      add constraint route_edit_locks_agent_day_key unique (agent_id, day_of_week);
  end if;
end $$;

select public.tenantize('route_edit_locks', true);

-- ---------------------------------------------------------------------------
-- has_role — legacy signature kept because callers pass the legacy vocabulary
-- ("admin"/"manager"), but `_role` is now text: the app_role enum no longer
-- exists and resurrecting it would keep a dead concept alive. Resolves through
-- profiles.role, the authoritative column, using the same mapping the
-- user_roles compat view uses.
-- ---------------------------------------------------------------------------
create or replace function public.has_role(_user_id uuid, _role text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = _user_id
      and case p.role
            when 'owner'      then 'admin'
            when 'dispatcher' then 'manager'
            when 'office'     then 'office'
            when 'tech'       then 'agent'
            when 'read_only'  then 'reporter'
          end = lower(btrim(_role))
  )
$$;

-- ---------------------------------------------------------------------------
-- get_own_agent_type — returns text; the agent_type enum was not carried over
-- and profiles.agent_type is a plain text column now.
-- Keyed on the primary key, so it can only ever read the row asked for.
-- ---------------------------------------------------------------------------
create or replace function public.get_own_agent_type(_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.agent_type from public.profiles p where p.id = _user_id limit 1
$$;

-- ---------------------------------------------------------------------------
-- get_assignable_staff — techs and dispatchers who can take route work.
-- TENANT SCOPE ADDED: the original returned every profile on the platform.
-- ---------------------------------------------------------------------------
create or replace function public.get_assignable_staff()
returns table(user_id uuid, full_name text, agent_type text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.full_name, p.agent_type
  from public.profiles p
  where p.company_id = (select public.auth_company_id())
    and coalesce(p.active, true)
    and (
      p.role in ('tech','dispatcher','owner','office')
      or exists (
        select 1 from public.route_assignments ra
        where ra.agent_id = p.id
          and ra.company_id = p.company_id
          and ra.active
      )
    )
  order by p.full_name
$$;

revoke execute on function public.has_role(uuid, text)      from anon;
revoke execute on function public.get_own_agent_type(uuid)  from anon;
revoke execute on function public.get_assignable_staff()    from anon;
grant  execute on function public.has_role(uuid, text)      to authenticated, service_role;
grant  execute on function public.get_own_agent_type(uuid)  to authenticated, service_role;
grant  execute on function public.get_assignable_staff()    to authenticated, service_role;
