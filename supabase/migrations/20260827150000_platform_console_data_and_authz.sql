-- Platform console: data + authorization layer
-- =============================================================================
-- WHAT THIS IS
--   The owner of OnePolerApp needs to see PLATFORM subscription revenue: which
--   pool companies signed up, which are trialing, which are actually paying us.
--   That is a view ACROSS tenants, and the person who wants it
--   (joe@floridasbestpools.com) is also an ordinary owner of one tenant
--   ("Florida's Best Pools"). Those two facts must not be conflated: being an
--   owner of a tenant is not the same as being the platform operator.
--
-- WHY IT IS SHAPED THIS WAY (measured 2026-08-27, this database)
--   public.tenantize(_table, _restrictive_fence boolean default false) makes
--   the RESTRICTIVE fence OPT-IN. Only 21 of 75 call sites pass true, so 28 of
--   81 tenant tables carry a restrictive fence and 53 -- including properties,
--   bodies_of_water, visits, work_orders, company_settings -- are held by a
--   single PERMISSIVE policy. A "platform admin" permissive policy would
--   therefore OPEN those 53 tables outright, and would be silently ANDed away
--   on the other 28. There is no policy-shaped answer here.
--
--   So there is no policy. Cross-tenant reading happens in exactly one place:
--   a SECURITY DEFINER function whose RETURN TYPE is aggregates. The security
--   argument is the return type -- a rowtype of counts and dates cannot be
--   coerced into yielding a customer list, whatever is done to the WHERE
--   clause. Every field below is a count, a date, a plan name, or the
--   subscriber's own company name. There is deliberately NO customer name,
--   address, phone, email, or any other row a tenant would consider theirs.
--   If a future screen appears to need per-customer detail, that is a
--   conversation about the security model, not a patch to this function.
--
--   Precedent extended: public.company_pool_count(uuid) is already a SECURITY
--   DEFINER aggregate. Its tenant guard (`if v_caller is not null and ...`) is
--   SKIPPED when the caller has no JWT, which is why one service-role session
--   can read two tenants' pool counts. This function does not repeat that: its
--   allow-list check is unconditional, and it is additionally unreachable from
--   anon/authenticated because EXECUTE is revoked from both.
--
--   NOT built on public.v_company_usage. That view has the right column list
--   but its body ends in `where id = auth_company_id()`, so it returns ZERO
--   rows to a service-role caller. Its column list is copied; the view is not.
--
-- CONCURRENCY
--   20260827120000_role_fence_in_the_database.sql is another workflow's file.
--   Nothing here edits it or any existing migration, table, policy or function.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. The allow-list.
--
-- RLS ON with ZERO POLICIES, plus every privilege revoked from anon and
-- authenticated. Postgres denies any row not matched by a PERMISSIVE policy,
-- and there are none, so no client-side role can SELECT this table, let alone
-- INSERT itself into it. FORCE is on so even the table owner is subject to it
-- if it ever stops being a BYPASSRLS role.
--
-- Membership is therefore only readable/writable by a BYPASSRLS role
-- (postgres, service_role), i.e. by a migration or by the platform console
-- edge function. That is intentional: the allow-list must not be editable from
-- inside the app by anyone, including the owner of a tenant.
-- -----------------------------------------------------------------------------
create table if not exists public.platform_admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now()
);

comment on table public.platform_admins is
  'Operators of the OnePolerApp platform itself. NOT tenant roles. RLS is on '
  'with zero policies and all privileges revoked from anon/authenticated, so '
  'this list is invisible and unwritable from any client session -- only a '
  'BYPASSRLS role (a migration, or the platform-console edge function running '
  'with the service-role key) can read or change it.';

alter table public.platform_admins enable row level security;
alter table public.platform_admins force row level security;

revoke all on public.platform_admins from public;
revoke all on public.platform_admins from anon;
revoke all on public.platform_admins from authenticated;
grant select on public.platform_admins to service_role;

-- -----------------------------------------------------------------------------
-- 2. The audit table.
--
-- Deliberately NOT public.activity_log. activity_log is per-tenant, carries no
-- restrictive fence, and its policy is FOR ALL -- which means a tenant could
-- DELETE the record of having been inspected. An audit trail a subject can
-- erase is not an audit trail. This table is platform-scoped, has no
-- company_id fence at all, and is written only by the definer function below.
-- -----------------------------------------------------------------------------
create table if not exists public.platform_admin_audit (
  id                uuid primary key default gen_random_uuid(),
  actor_user_id     uuid not null,
  action            text not null,
  target_company_id uuid,
  params            jsonb not null default '{}'::jsonb,
  at                timestamptz not null default now()
);

comment on table public.platform_admin_audit is
  'Append-only record of every cross-tenant platform read. Separate from '
  'public.activity_log on purpose: activity_log is per-tenant and its FOR ALL '
  'policy would let the inspected tenant delete the evidence.';

create index if not exists platform_admin_audit_at_idx
  on public.platform_admin_audit (at desc);
create index if not exists platform_admin_audit_actor_idx
  on public.platform_admin_audit (actor_user_id, at desc);

alter table public.platform_admin_audit enable row level security;
alter table public.platform_admin_audit force row level security;

revoke all on public.platform_admin_audit from public;
revoke all on public.platform_admin_audit from anon;
revoke all on public.platform_admin_audit from authenticated;
grant select on public.platform_admin_audit to service_role;

-- -----------------------------------------------------------------------------
-- 3. The roster. AGGREGATES ONLY.
--
-- Every column below is grounded in a real column; the mapping is stated in
-- the comment on the function so a future reader can check the claim without
-- re-deriving it.
--
-- The one number that matters most is PAYING. `status = 'active'` is NOT a
-- proxy for paying: as of 2026-08-27 exactly one tenant (Florida's Best Pools)
-- reads status='active' with a current_period_end and NO stripe_subscription_id
-- -- that status was set by hand. A naive count would report one paying
-- customer where there are zero, as the first number on the owner's revenue
-- screen. So `paying` requires BOTH status='active' AND a non-null
-- stripe_subscription_id, and the leftover case is returned as its own
-- countable state, 'active_without_subscription', rather than being silently
-- counted or silently dropped. The owner needs to SEE that discrepancy.
-- -----------------------------------------------------------------------------
create or replace function public.platform_company_roster(p_actor uuid)
returns table (
  company_id                  uuid,
  company_name                text,
  signed_up_at                timestamptz,
  plan                        text,
  plan_interval               text,
  status                      text,
  lifecycle_state             text,
  trial_ends_at               timestamptz,
  trial_days_remaining        integer,
  current_period_end          timestamptz,
  canceled_at                 timestamptz,
  cancel_scheduled            boolean,
  has_stripe_subscription     boolean,
  has_stripe_platform_customer boolean,
  active_user_count           integer,
  customer_count              integer,
  active_customer_count       integer,
  active_pool_count           integer,
  last_activity_at            timestamptz
)
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  -- Unconditional. Unlike company_pool_count, this guard does not have a
  -- "caller has no JWT" escape hatch -- a service-role caller is exactly the
  -- caller we are defending against here, because the edge function is the
  -- only thing holding that key and its whole job is to prove who the human is
  -- before it gets here.
  if p_actor is null then
    raise exception 'platform_company_roster: actor is required'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (select 1 from public.platform_admins pa where pa.user_id = p_actor) then
    raise exception 'platform_company_roster: % is not a platform admin', p_actor
      using errcode = 'insufficient_privilege';
  end if;

  -- If somebody ever does reach this with a real JWT, they may only act as
  -- themselves. Belt to the EXECUTE-revoked braces.
  if auth.uid() is not null and auth.uid() <> p_actor then
    raise exception 'platform_company_roster: actor % does not match caller %',
      p_actor, auth.uid()
      using errcode = 'insufficient_privilege';
  end if;

  -- Same transaction as the read: this INSERT and the RETURN QUERY below are
  -- one statement's worth of work inside one function call. If the caller's
  -- transaction rolls back, so does the read; there is no path that returns
  -- rows without leaving a row here.
  insert into public.platform_admin_audit (actor_user_id, action, target_company_id, params)
  values (p_actor, 'platform_company_roster', null, jsonb_build_object('at', now()));

  return query
  select
    c.id,                                                        -- companies.id
    c.name,                                                      -- companies.name (the SUBSCRIBER's name, never an end customer)
    c.created_at,                                                -- companies.created_at  -> SIGN-UPS
    c.plan,                                                      -- companies.plan        -> plan mix
    c.plan_interval,                                             -- companies.plan_interval
    c.status,                                                    -- companies.status (raw, unmassaged)
    case                                                         -- derived, see header
      when c.status = 'active'   and c.stripe_subscription_id is not null then 'paying'
      when c.status = 'active'   and c.stripe_subscription_id is null     then 'active_without_subscription'
      when c.status = 'trialing' and c.trial_ends_at is not null
                                 and c.trial_ends_at > now()              then 'trialing'
      when c.status = 'trialing'                                          then 'trial_expired'
      when c.status = 'canceled'                                          then 'canceled'
      when c.status = 'past_due'                                          then 'past_due'
      when c.status = 'suspended'                                         then 'suspended'
      else 'unknown'
    end,
    c.trial_ends_at,                                             -- companies.trial_ends_at
    -- Only meaningful while the company is actually ON a trial. Every company
    -- keeps its trial_ends_at forever, so computing this for a paying tenant
    -- yields things like -389, which reads as a number rather than as "not
    -- applicable". Null is the honest answer there. Negative here therefore
    -- means exactly one thing: a trial that lapsed without converting.
    case when c.status <> 'trialing' or c.trial_ends_at is null then null
         else floor(extract(epoch from (c.trial_ends_at - now())) / 86400.0)::int
    end,
    c.current_period_end,                                        -- companies.current_period_end
    c.canceled_at,                                               -- companies.canceled_at
    (c.canceled_at is not null),                                 -- companies.canceled_at
    (c.stripe_subscription_id is not null),                      -- companies.stripe_subscription_id  -> the PAYING test
    (c.stripe_platform_customer_id is not null),                 -- companies.stripe_platform_customer_id
    (select count(*)::int from public.profiles pr                -- profiles.active, same rule as v_company_usage
       where pr.company_id = c.id and pr.active is distinct from false),
    (select count(*)::int from public.customers cu                -- customers rows, COUNT ONLY
       where cu.company_id = c.id),
    (select count(*)::int from public.customers cu                -- customers.status = 'active'
       where cu.company_id = c.id and cu.status = 'active'),
    (select count(*)::int from public.bodies_of_water b           -- same predicate as company_pool_count()
       join public.properties p on p.id = b.property_id
      where b.company_id = c.id
        and b.active is distinct from false
        and p.active is distinct from false),
    (select max(al.created_at) from public.activity_log al        -- activity_log.created_at
       where al.company_id = c.id)
  from public.companies c
  order by c.created_at;
end;
$$;

comment on function public.platform_company_roster(uuid) is
  'One row per company, AGGREGATES ONLY -- counts, dates, plan names and the '
  'subscriber company''s own name. Never an end customer''s name, address, '
  'phone or email; the return type is the security boundary. '
  'Grounding: signed_up_at=companies.created_at; plan/plan_interval/status/'
  'trial_ends_at/current_period_end/canceled_at are the columns of the same '
  'name; has_stripe_subscription=companies.stripe_subscription_id is not null; '
  'has_stripe_platform_customer=companies.stripe_platform_customer_id is not '
  'null; active_user_count=profiles.active is distinct from false; '
  'customer_count/active_customer_count=customers (+ customers.status); '
  'active_pool_count=bodies_of_water join properties, both .active, identical '
  'to company_pool_count(); last_activity_at=max(activity_log.created_at). '
  'lifecycle_state is derived: paying requires status=active AND a non-null '
  'stripe_subscription_id -- active-without-a-subscription is returned as its '
  'own state, not folded into paying.';

-- EXECUTE revoked from the client-facing roles. The only callers left are
-- postgres and service_role, i.e. a migration or the platform-console edge
-- function -- which authenticates the human before it calls this.
revoke all on function public.platform_company_roster(uuid) from public;
revoke all on function public.platform_company_roster(uuid) from anon;
revoke all on function public.platform_company_roster(uuid) from authenticated;
grant execute on function public.platform_company_roster(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 4. Seed exactly one operator, resolved by email, failing loudly if absent.
--    A hard-coded uuid would silently seed nothing on a rebuilt database.
-- -----------------------------------------------------------------------------
do $$
declare
  v_user uuid;
begin
  select id into v_user from auth.users where lower(email) = 'joe@floridasbestpools.com';

  if v_user is null then
    raise exception
      'platform console seed: no auth.users row for joe@floridasbestpools.com. '
      'Refusing to create the platform console with an empty allow-list.';
  end if;

  insert into public.platform_admins (user_id, granted_by)
  values (v_user, null)            -- bootstrap grant; there is no prior admin to attribute it to
  on conflict (user_id) do nothing;
end $$;

commit;
