-- ============================================================================
-- Undo for seed-autopay-subscriptions.sql. RUN BY HAND. Gives the owner their
-- tenant back exactly as it was.
-- ============================================================================
--
--     \i supabase/scripts/seed-autopay-subscriptions-teardown.sql
--
-- THE HANDLE IS PLAIN DATA, NOT A FUNCTION. Every row the seed wrote carries a
-- Stripe-shaped id containing the literal string SEEDTEST:
--     customer_payment_methods.stripe_payment_method_id  pm_SEEDTEST_*
--     customer_subscriptions.stripe_price_id             price_SEEDTEST_*
--     invoices.stripe_invoice_id                         in_SEEDTEST_*
--     payments.stripe_charge_id                          ch_SEEDTEST_*
-- so this file still works if the seed_autopay schema has already been dropped
-- or the generator file is gone. stripe_price_id is the handle for
-- subscriptions rather than stripe_subscription_id, because one seeded row
-- deliberately has a NULL subscription id.
--
-- Real rows are safe: a genuine Stripe id is base58 and cannot contain a run
-- like "SEEDTEST", so the LIKE below cannot match one. The tenant fence and
-- the SEEDTEST filter are ANDed on every statement -- neither alone deletes
-- anything.
--
-- ORDER MATTERS. payments hold a foreign key to invoices, so payments go
-- first. Nothing here deletes a customer or a property: the seed only ever
-- attached to people who were already there.
--
-- Safe to re-run; every statement is a no-op once its rows are gone.
-- ============================================================================

do $$
declare
  v_company uuid := '533b743b-0551-4b86-866b-dc602e6b0c2f';
  n_pay     bigint;
  n_inv     bigint;
  n_sub     bigint;
  n_pm      bigint;
begin
  if not exists (
    select 1 from public.companies c
     where c.id = v_company and c.name = 'Florida''s Best Pools'
  ) then
    raise exception
      'teardown target % is not Florida''s Best Pools -- refusing to delete', v_company
      using errcode = 'insufficient_privilege';
  end if;

  delete from public.payments
   where company_id = v_company
     and stripe_charge_id like '%SEEDTEST%';
  get diagnostics n_pay = row_count;

  delete from public.invoices
   where company_id = v_company
     and stripe_invoice_id like '%SEEDTEST%';
  get diagnostics n_inv = row_count;

  delete from public.customer_subscriptions
   where company_id = v_company
     and stripe_price_id like '%SEEDTEST%';
  get diagnostics n_sub = row_count;

  delete from public.customer_payment_methods
   where company_id = v_company
     and stripe_payment_method_id like '%SEEDTEST%';
  get diagnostics n_pm = row_count;

  raise notice 'removed: % payments, % invoices, % subscriptions, % payment methods',
    n_pay, n_inv, n_sub, n_pm;
end
$$;

-- The generator's own scaffolding. Dropping it is optional -- the deletes above
-- do not depend on it -- but leaving a seed_autopay schema behind in a live
-- tenant invites somebody to run it again by accident.
drop schema if exists seed_autopay cascade;

-- ── Proof it is gone. Every count should be 0. ──────────────────────────────
select 'customer_payment_methods' as table_name,
       count(*) filter (where stripe_payment_method_id like '%SEEDTEST%') as seeded_left,
       count(*) as total_in_tenant
  from public.customer_payment_methods
 where company_id = '533b743b-0551-4b86-866b-dc602e6b0c2f'
union all
select 'customer_subscriptions',
       count(*) filter (where stripe_price_id like '%SEEDTEST%'),
       count(*)
  from public.customer_subscriptions
 where company_id = '533b743b-0551-4b86-866b-dc602e6b0c2f'
union all
select 'invoices',
       count(*) filter (where stripe_invoice_id like '%SEEDTEST%'),
       count(*)
  from public.invoices
 where company_id = '533b743b-0551-4b86-866b-dc602e6b0c2f'
union all
select 'payments',
       count(*) filter (where stripe_charge_id like '%SEEDTEST%'),
       count(*)
  from public.payments
 where company_id = '533b743b-0551-4b86-866b-dc602e6b0c2f';
