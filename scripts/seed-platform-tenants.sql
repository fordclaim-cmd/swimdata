-- =============================================================================
-- scripts/seed-platform-tenants.sql
--
-- Seeds PLATFORM tenants (rows in public.companies -- pool companies that are
-- customers of OnePolerApp) so the platform console below Settings has real
-- states to render. It does NOT create customers, properties, pools, visits or
-- auth users; see "USERS" below.
--
-- Three modes. The default is STATUS, which reads and changes nothing.
--
--   status  (default)  run this file as-is
--   seed               select set_config('onepooler.seed_mode','seed',false);
--                      ...then run this file in the SAME session
--   undo               select set_config('onepooler.seed_mode','undo',false);
--                      ...then run this file in the SAME session
--
--   psql:        psql "$DB_URL" -c "select set_config('onepooler.seed_mode','seed',false)" \
--                              -f scripts/seed-platform-tenants.sql
--                (or set_config then \i scripts/seed-platform-tenants.sql in one session)
--   SQL editor:  paste the set_config line above the file contents, run both together.
--
-- IDEMPOTENT. Every seeded row has a deterministic id derived from its slug
--   md5('onepooler-seed-tenant:' || slug)::uuid
-- so re-running `seed` upserts the same 23 rows rather than adding more. Dates
-- are written relative to now() at insert time, so a re-run also re-anchors the
-- trial and billing-period dates to "today" -- that is deliberate: a seed whose
-- trials all expired three months ago stops exercising the screen.
--
-- REVERSIBLE. `undo` deletes exactly `slug like 'seed-%'`. Every FK into
-- companies is ON DELETE CASCADE (stripe_webhook_events is ON DELETE SET NULL),
-- so the delete cleans up after itself. The three real tenants do not match the
-- prefix and are never touched.
--
-- MARKERS -- how to tell a seeded row from a real one at a glance:
--   * slug starts with                          seed-
--   * stripe_subscription_id starts with        sub_SEEDTEST_
--   * stripe_platform_customer_id starts with   cus_SEEDTEST_
--   Real Stripe ids are base62 with no underscore after the prefix
--   (sub_1Q9xAbCdEf...), so a SEEDTEST id cannot collide with a live one.
--   The NAMES are deliberately realistic -- the owner asked for names that read
--   like pool companies -- so the slug is the marker, not the name.
--
-- USERS: this seed creates ZERO auth users and ZERO profiles. profiles.user_id
-- points at auth.users, and a login-capable account should not be conjured just
-- to make a column non-zero. Every seeded tenant therefore reports 0 active
-- users, 0 customers and 0 pools in the console. That is a true reading of the
-- data, not a bug.
--
-- WHAT "PAYING" MEANS HERE: status = 'active' AND stripe_subscription_id IS NOT
-- NULL. Status alone is not enough -- one real tenant reads active with no
-- subscription behind it because the status was set by hand. The seed puts rows
-- on both sides of that line on purpose:
--   10 active    WITH a subscription  -> paying
--    1 canceled  WITH a subscription  -> not paying
--    1 past_due  WITH a subscription  -> not paying
--    1 suspended WITH a subscription  -> not paying
-- so a console that counts status alone reports 13 and is visibly wrong.
-- =============================================================================

do $seed$
declare
  v_mode text := coalesce(nullif(current_setting('onepooler.seed_mode', true), ''), 'status');
  v_n    integer;
begin
  if v_mode not in ('status', 'seed', 'undo') then
    raise exception 'onepooler.seed_mode must be one of status, seed, undo (got %)', v_mode;
  end if;

  if v_mode = 'undo' then
    select count(*) into v_n from public.companies where slug like 'seed-%';
    -- The seed defines 23 rows. A prefix match far larger than that means
    -- something other than this script owns those rows; stop rather than guess.
    if v_n > 60 then
      raise exception 'refusing to delete % companies matching the seed- slug prefix (expected at most 23)', v_n;
    end if;
    delete from public.companies where slug like 'seed-%';
    get diagnostics v_n = row_count;
    raise notice 'undo: deleted % seeded tenant(s)', v_n;
  end if;

  if v_mode = 'seed' then
    insert into public.companies (
      id, name, slug, timezone, status, plan, plan_interval,
      created_at, trial_ends_at, current_period_end,
      stripe_subscription_id, stripe_platform_customer_id, canceled_at
    )
    select
      md5('onepooler-seed-tenant:' || c.slug)::uuid,
      c.name,
      c.slug,
      c.tz,
      c.status,
      c.plan,
      c.plan_interval,
      c.created_at,
      case when c.trial_days is null then null else now() + make_interval(days => c.trial_days) end,
      -- current_period_end is anchored to created_at, NOT to a fixed day offset,
      -- so it always lands on a real renewal anniversary of the signup date:
      --   'next' -> the upcoming renewal (future)   'last' -> the one just gone (past)
      case
        when c.period_rule is null then null
        when c.plan_interval = 'year' then
          c.created_at + make_interval(years => c.years_elapsed
                                                + case when c.period_rule = 'next' then 1 else 0 end)
        else
          c.created_at + make_interval(months => c.months_elapsed
                                                 + case when c.period_rule = 'next' then 1 else 0 end)
      end,
      case when c.has_sub then 'sub_SEEDTEST_' || replace(substring(c.slug from 6), '-', '_') end,
      case when c.has_sub then 'cus_SEEDTEST_' || replace(substring(c.slug from 6), '-', '_') end,
      case when c.canceled_days is null then null else now() - make_interval(days => c.canceled_days) end
    from (
      select
        s.*,
        now() - make_interval(days => s.created_days_ago) as created_at,
        extract(year from age(now(), now() - make_interval(days => s.created_days_ago)))::int
          as years_elapsed,
        (extract(year  from age(now(), now() - make_interval(days => s.created_days_ago)))::int * 12
         + extract(month from age(now(), now() - make_interval(days => s.created_days_ago)))::int)
          as months_elapsed
      from (values
      -- name                             slug                                     timezone               status      plan       interval  created  trial  period  sub    canceled
      -- ---- 10 PAYING: active AND a real subscription id, growth plan, mixed intervals ----
      ('Clearwater Pool Care',            'seed-clearwater-pool-care',             'America/New_York',    'active',   'growth',  'month',     186,  -172, 'next', true,  null),
      ('Blue Horizon Pools',              'seed-blue-horizon-pools',               'America/Los_Angeles', 'active',   'growth',  'year',      402,  -388, 'next', true,  null),
      ('Sunbelt Pool Service',            'seed-sunbelt-pool-service',             'America/Phoenix',     'active',   'growth',  'month',     152,  -138, 'next', true,  null),
      ('Coral Bay Pool and Spa',          'seed-coral-bay-pool-and-spa',           'America/New_York',    'active',   'growth',  'month',     131,  -117, 'next', true,  null),
      ('Emerald Tide Pool Co',            'seed-emerald-tide-pool-co',             'America/Chicago',     'active',   'growth',  'month',     118,  -104, 'next', true,  null),
      ('Gulf Coast Aquatics',             'seed-gulf-coast-aquatics',              'America/Chicago',     'active',   'growth',  'year',      289,  -275, 'next', true,  null),
      ('Palmetto Pool Pros',              'seed-palmetto-pool-pros',               'America/New_York',    'active',   'growth',  'month',      97,   -83, 'next', true,  null),
      ('Silver Springs Pool Maintenance', 'seed-silver-springs-pool-maintenance',  'America/New_York',    'active',   'growth',  'month',      74,   -60, 'next', true,  null),
      ('Lakeland Pool Techs',             'seed-lakeland-pool-techs',              'America/New_York',    'active',   'growth',  'year',       61,   -47, 'next', true,  null),
      ('Anchor Point Pool Service',       'seed-anchor-point-pool-service',        'America/New_York',    'active',   'growth',  'month',      38,   -24, 'next', true,  null),
      -- ---- 10 TRIALING: no subscription. 7 still running, 3 already expired ----
      ('Riverbend Pool Company',          'seed-riverbend-pool-company',           'America/Chicago',     'trialing', 'growth',  'month',       2,    12,  null,  false, null),
      ('Cypress Creek Pools',             'seed-cypress-creek-pools',              'America/New_York',    'trialing', 'starter', 'month',       5,     9,  null,  false, null),
      ('Harborview Pool Service',         'seed-harborview-pool-service',          'America/New_York',    'trialing', 'growth',  'year',        8,     6,  null,  false, null),
      ('Whitecap Pool Care',              'seed-whitecap-pool-care',               'America/Los_Angeles', 'trialing', 'free',    'month',      11,     3,  null,  false, null),
      ('Sandpiper Pool and Patio',        'seed-sandpiper-pool-and-patio',         'America/New_York',    'trialing', 'starter', 'month',      13,     1,  null,  false, null),
      ('Tarpon Springs Pool Co',          'seed-tarpon-springs-pool-co',           'America/New_York',    'trialing', 'growth',  'month',      12,     2,  null,  false, null),
      ('Marlin Bay Pool Service',         'seed-marlin-bay-pool-service',          'America/Chicago',     'trialing', 'growth',  'month',      15,    -1,  null,  false, null),
      ('Sawgrass Pool Maintenance',       'seed-sawgrass-pool-maintenance',        'America/New_York',    'trialing', 'starter', 'month',      20,    -6,  null,  false, null),
      ('Driftwood Pool Care',             'seed-driftwood-pool-care',              'America/Los_Angeles', 'trialing', 'free',    'month',      27,   -13,  null,  false, null),
      ('Osprey Pool Solutions',           'seed-osprey-pool-solutions',            'America/Phoenix',     'trialing', 'growth',  'year',        0,    14,  null,  false, null),
      -- ---- 3 CHURN/DUNNING states: all three hold a subscription id, none is paying.
      --      One per remaining companies.status value, so no lifecycle branch on the
      --      console renders against an empty set. ----
      ('Northstar Pool Group',            'seed-northstar-pool-group',             'America/Chicago',     'canceled',  'growth',  'month',    244,  -230, 'last', true,    18),
      ('Coquina Pool Services',           'seed-coquina-pool-services',            'America/New_York',    'past_due',  'starter', 'month',    166,  -152, 'last', true,  null),
      ('Bayside Pool Management',         'seed-bayside-pool-management',          'America/Chicago',     'suspended', 'growth',  'month',    209,  -195, 'last', true,  null)
      ) as s(name, slug, tz, status, plan, plan_interval,
             created_days_ago, trial_days, period_rule, has_sub, canceled_days)
    ) as c
    on conflict (id) do update set
      name                        = excluded.name,
      timezone                    = excluded.timezone,
      status                      = excluded.status,
      plan                        = excluded.plan,
      plan_interval               = excluded.plan_interval,
      created_at                  = excluded.created_at,
      trial_ends_at               = excluded.trial_ends_at,
      current_period_end          = excluded.current_period_end,
      stripe_subscription_id      = excluded.stripe_subscription_id,
      stripe_platform_customer_id = excluded.stripe_platform_customer_id,
      canceled_at                 = excluded.canceled_at;
    get diagnostics v_n = row_count;
    raise notice 'seed: upserted % tenant(s)', v_n;
  end if;
end
$seed$;

-- Report. Every number names the column it is counted from, and these are the
-- same predicates the platform console must use.
select
  coalesce(nullif(current_setting('onepooler.seed_mode', true), ''), 'status')      as mode,
  count(*)                                                                          as companies_total,
  count(*) filter (where slug like 'seed-%')                                        as seeded_rows,
  count(*) filter (where slug not like 'seed-%')                                    as real_rows,
  -- signed up = a company row exists, dated by created_at
  count(*) filter (where created_at >= now() - interval '30 days')                  as signed_up_last_30d,
  -- paying = active status AND a real subscription behind it
  count(*) filter (where status = 'active' and stripe_subscription_id is not null)  as paying,
  -- the trap: active on paper, nothing billing
  count(*) filter (where status = 'active' and stripe_subscription_id is null)      as active_no_subscription,
  count(*) filter (where status = 'trialing' and trial_ends_at > now())             as trialing_now,
  count(*) filter (where status = 'trialing' and trial_ends_at <= now())            as trial_expired_unconverted,
  count(*) filter (where status = 'past_due')                                       as past_due,
  count(*) filter (where status = 'canceled')                                       as canceled,
  count(*) filter (where plan_interval = 'year')                                    as annual,
  count(*) filter (where plan_interval = 'month')                                   as monthly
from public.companies;

-- Per-tenant detail, for eyeballing what the console should render:
--
--   select name, plan, plan_interval, status, created_at::date as signed_up,
--          trial_ends_at::date as trial_ends, current_period_end::date as period_end,
--          stripe_subscription_id, canceled_at::date as canceled,
--          (status = 'active' and stripe_subscription_id is not null) as is_paying
--   from public.companies
--   order by is_paying desc, status, created_at;
