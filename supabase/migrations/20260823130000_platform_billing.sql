-- ============================================================================
-- Platform billing — OnePolerApp charges pool companies.
--
-- This is the second, entirely separate Stripe integration:
--   (A) homeowner  -> pool company   : existing stripe-webhook, Connect later
--   (B) pool co    -> OnePolerApp    : THIS. Subscription billing for the SaaS.
-- They must never share a webhook endpoint, a secret, or an event table row.
--
-- Also repairs a live production break found 2026-08-23: the existing
-- stripe-webhook dedups by inserting into public.stripe_webhook_events, and
-- that table DOES NOT EXIST. Its insert therefore fails with 42P01 (not the
-- 23505 the code special-cases), so the handler returns 500 and Stripe retries
-- forever — meaning no homeowner payment has ever been recorded. Creating the
-- table fixes that path as well as serving the new platform webhook.
--
-- Pricing set by the owner 2026-08-23: Free (10 pools) / Starter $39 / Growth $79.
-- Mirrors src/marketing/plans.ts, which is the single source of truth for the
-- customer-facing numbers. The database stores only the plan ID.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Webhook event log — shared shape, two sources, one uniqueness guarantee.
--    Stripe event ids are globally unique, so a single table is safe and makes
--    "did we ever see this event?" one lookup.
-- ---------------------------------------------------------------------------
create table if not exists public.stripe_webhook_events (
  id          uuid primary key default gen_random_uuid(),
  event_id    text not null unique,
  event_type  text not null,
  -- 'customer' = homeowner paying a pool company (stripe-webhook)
  -- 'platform' = pool company paying OnePolerApp (stripe-platform-webhook)
  source      text not null default 'customer'
                check (source in ('customer', 'platform')),
  company_id  uuid references public.companies(id) on delete set null,
  payload     jsonb,
  received_at timestamptz not null default now()
);

create index if not exists stripe_webhook_events_type_idx
  on public.stripe_webhook_events (event_type, received_at desc);

-- Service-role only. RLS on with zero policies = deny for every non-bypass
-- role, which is exactly right for an internal audit log.
alter table public.stripe_webhook_events enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Subscription state on the tenant.
-- ---------------------------------------------------------------------------
alter table public.companies
  add column if not exists stripe_subscription_id text,
  add column if not exists plan_interval          text not null default 'month',
  add column if not exists current_period_end     timestamptz,
  add column if not exists canceled_at            timestamptz;

create unique index if not exists companies_stripe_subscription_id_key
  on public.companies (stripe_subscription_id)
  where stripe_subscription_id is not null;

create unique index if not exists companies_stripe_platform_customer_id_key
  on public.companies (stripe_platform_customer_id)
  where stripe_platform_customer_id is not null;

-- ---------------------------------------------------------------------------
-- 3. Plan vocabulary. The old default 'route' predates the current pricing and
--    matches nothing the app or the marketing site knows about.
--
--    baseline_01 already shipped a companies_plan_check pinned to
--    ('route','route_pro','route_scale'), so the rename below MUST drop it
--    first — otherwise the UPDATE trips the old constraint before the new one
--    is ever considered.
--
--    companies_status_check is also rebuilt: it spelled the terminal state
--    'cancelled' (British) while every Stripe-mirroring field in this codebase
--    — customer_subscriptions.status, canceled_at, manage-invoices — uses the
--    US 'canceled'. companies.status mirrors a Stripe subscription, so it
--    joins that convention. The app's own domain statuses (visits, jobs,
--    tasks, customers) keep 'cancelled' and are untouched.
--    No row currently holds either value, so there is nothing to migrate.
-- ---------------------------------------------------------------------------
alter table public.companies drop constraint if exists companies_plan_check;
alter table public.companies drop constraint if exists companies_status_check;
alter table public.companies drop constraint if exists companies_plan_interval_check;

update public.companies
   set plan = case plan
                when 'route'       then 'free'
                when 'route_pro'   then 'starter'
                when 'route_scale' then 'growth'
                else plan
              end
 where plan in ('route', 'route_pro', 'route_scale');

update public.companies set plan = 'free'
 where plan is null or plan not in ('free', 'starter', 'growth');

alter table public.companies alter column plan set default 'free';

-- Normalise any pre-existing British spelling before the new check lands.
update public.companies set status = 'canceled' where status = 'cancelled';
update public.companies set status = 'trialing'
 where status is null
    or status not in ('trialing', 'active', 'past_due', 'canceled', 'suspended');

alter table public.companies
  add constraint companies_plan_check check (plan in ('free', 'starter', 'growth'));

alter table public.companies
  add constraint companies_status_check
  check (status in ('trialing', 'active', 'past_due', 'canceled', 'suspended'));

alter table public.companies
  add constraint companies_plan_interval_check check (plan_interval in ('month', 'year'));

-- ---------------------------------------------------------------------------
-- 4. Plan limits, in the database rather than only in the UI.
--    A cap enforced solely in React is not a cap.
-- ---------------------------------------------------------------------------
create or replace function public.plan_pool_limit(p_plan text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_plan
           when 'free'    then 10
           when 'starter' then 50
           else null            -- growth: unlimited
         end
$$;

grant execute on function public.plan_pool_limit(text) to authenticated, service_role;

create or replace function public.enforce_pool_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_plan   text;
  v_limit  integer;
  v_count  integer;
begin
  select c.plan into v_plan from public.companies c where c.id = new.company_id;
  v_limit := public.plan_pool_limit(v_plan);
  if v_limit is null then
    return new;                       -- unlimited
  end if;

  select count(*) into v_count
  from public.bodies_of_water b
  where b.company_id = new.company_id;

  if v_count >= v_limit then
    raise exception
      'Plan limit reached: the % plan includes % pools. Upgrade to add more.',
      v_plan, v_limit
      using errcode = 'check_violation',
            hint    = 'https://www.onepolerapp.com/pricing';
  end if;

  return new;
end
$fn$;

drop trigger if exists bodies_of_water_plan_limit on public.bodies_of_water;
create trigger bodies_of_water_plan_limit
  before insert on public.bodies_of_water
  for each row execute function public.enforce_pool_limit();

-- ---------------------------------------------------------------------------
-- 5. Convenience view for the billing screen: current usage vs the plan cap.
-- ---------------------------------------------------------------------------
create or replace view public.v_company_usage
with (security_invoker = on) as
  select c.id                                   as company_id,
         c.plan,
         c.status,
         c.trial_ends_at,
         c.current_period_end,
         public.plan_pool_limit(c.plan)         as pool_limit,
         (select count(*) from public.bodies_of_water b where b.company_id = c.id) as pool_count,
         (select count(*) from public.profiles p
           where p.company_id = c.id and p.active is distinct from false)          as user_count
    from public.companies c;

comment on table  public.stripe_webhook_events is
  'Idempotency + audit log for BOTH Stripe integrations. source distinguishes them.';
comment on function public.enforce_pool_limit() is
  'Blocks pool creation past the plan cap. Server-side so the limit is real.';
