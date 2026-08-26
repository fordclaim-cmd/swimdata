-- Two additions the scheduling UI needs.
--
-- Recorded here because it was applied directly to nehptsmfefgekpbjflqg and had
-- no repo file: the only definition of visit_frequency in supabase/migrations/
-- is baseline_03_pool_domain.sql, which stops at 'custom'. Without this file a
-- rebuild from source would drop three_times_weekly and four_times_weekly and
-- take the whole 3x/4x feature — and the Pool Class control — with it.
--
-- 1. POOL CLASS — commercial vs residential, per pool.
--
-- bodies_of_water.pool_type already existed as free text and was NULL on all
-- 295 pools in every tenant, so there was nothing to migrate and no risk of
-- reinterpreting existing data. A CHECK rather than an enum: this is a short,
-- stable list the UI drives, and a CHECK can be changed without the
-- ALTER TYPE ... ADD VALUE transaction restrictions an enum imposes.
--
-- NULL is meaningful and is the default: it is the "Please select" state. A pool
-- whose class nobody has set should read as unanswered rather than being
-- silently defaulted to one or the other, because the class drives pricing and
-- service expectations and a wrong default is worse than a blank.
alter table public.bodies_of_water
  drop constraint if exists bodies_of_water_pool_type_check;

alter table public.bodies_of_water
  add constraint bodies_of_water_pool_type_check
  check (pool_type is null or pool_type in ('commercial', 'residential'));

comment on column public.bodies_of_water.pool_type is
  'Pool class: commercial | residential. NULL means not yet set — the UI shows "Please select".';

-- 2. THREE- AND FOUR-TIMES-WEEKLY SERVICE.
--
-- visit_frequency had weekly, twice_weekly, biweekly, monthly, custom. A
-- commercial account serviced Mon/Wed/Fri had no way to say so.
--
-- Worth being explicit about what these values do and do NOT do: multi-day
-- service is modelled as one route_assignments ROW PER WEEKDAY, each on a weekly
-- cadence. A Mon/Wed/Fri pool is three rows. The materializers derive their
-- interval as `biweekly => 14, monthly => 28, else 7`, so these new values
-- correctly fall into the 7-day bucket and need no cadence change. They are the
-- label that tells the UI how many days to expect, and they let a report say
-- "3x weekly" instead of inferring it from a row count.
alter type public.visit_frequency add value if not exists 'three_times_weekly' after 'twice_weekly';
alter type public.visit_frequency add value if not exists 'four_times_weekly' after 'three_times_weekly';
